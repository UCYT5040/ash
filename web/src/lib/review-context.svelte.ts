import type {
	AcpAvailableCommand,
	AriDecisionDraft,
	AriProject,
	AriProjectReadme,
	AuditBundle,
	DemoRecipe,
	DemoState,
	HumanReview,
	Recommendation
} from '@ash/shared';
import { getContext, setContext } from 'svelte';
import { invalidateAll } from '$app/navigation';
import {
	cancelDaemonJob,
	checkDaemonHealth,
	clearDaemonCache,
	DaemonClientError,
	getAcpSessions,
	getAriProject,
	getAriReadme,
	getDaemonStatus,
	listDaemonJobs,
	listDemos,
	probeAcpCommands,
	saveAriDraft,
	sendAcpChat,
	startCheckJob,
	startDemo,
	startTriageJob,
	stopDemo,
	subscribeDaemonEvents,
	type AcpCheckResultRecord,
	type AcpSessionWithEntries,
	type DaemonJobSummary
} from './daemon-client';
import type { UserDaemonLink } from './server/onboarding';
import { toaster } from './toaster';

const REVIEW_CTX_KEY = Symbol('ash-review-state');

export interface ConnectedReviewDaemon {
	daemonId: string;
	daemonUrl: string;
	daemonToken: string;
}

export class ReviewState {
	programSlug = $state('');
	projectId = $state('');
	ariBaseUrl = $state('https://ari.hackclub.com');

	daemon = $state<ConnectedReviewDaemon | null>(null);
	connecting = $state(true);
	loadingProject = $state(false);
	projectError = $state<string | null>(null);

	project = $state<AriProject | null>(null);
	readme = $state<AriProjectReadme | null>(null);
	localAudit = $state<AuditBundle | null>(null);
	localRecommendation = $state<Recommendation | null>(null);
	localHumanReview = $state<HumanReview | null>(null);
	localDemoRecipe = $state<DemoRecipe | null>(null);
	acpChecks = $state<AcpCheckResultRecord[]>([]);
	acpSessions = $state<AcpSessionWithEntries[]>([]);
	acpAvailableCommands = $state<AcpAvailableCommand[]>([]);
	probingCommands = $state(false);
	acpConfigured = $state<{ provider: string; model: string } | null>(null);
	sandboxBackend = $state<string>('auto');

	demoState = $state<DemoState | null>(null);
	demoNote = $state<string | null>(null);
	demoBusy = $state(false);

	activeCheckJob = $state<DaemonJobSummary | null>(null);
	activeTriageJob = $state<DaemonJobSummary | null>(null);
	activeChatJob = $state<DaemonJobSummary | null>(null);

	streamingText = $state('');
	streamingToolActivity = $state<string[]>([]);
	streamingStatus = $state<string | null>(null);

	private unsubscribeSse: (() => void) | null = null;
	private savedLinks: UserDaemonLink[] = [];

	readonly ariUrl = $derived(
		`${this.ariBaseUrl.replace(/\/+$/, '')}/p/${encodeURIComponent(this.programSlug)}/review/${encodeURIComponent(this.projectId)}`
	);

	constructor(programSlug: string, projectId: string) {
		this.programSlug = programSlug;
		this.projectId = projectId;
	}

	async connectAndLoad(links: UserDaemonLink[], programSlug: string, projectId: string) {
		if (this.programSlug !== programSlug || this.projectId !== projectId) {
			this.localHumanReview = null;
		}
		this.savedLinks = links;
		this.programSlug = programSlug;
		this.projectId = projectId;
		this.connecting = true;
		this.projectError = null;
		this.unsubscribeSse?.();
		this.unsubscribeSse = null;

		let found: ConnectedReviewDaemon | null = null;
		for (const link of links) {
			try {
				await checkDaemonHealth(link.daemonUrl, AbortSignal.timeout(1500));
				const status = await getDaemonStatus(
					link.daemonUrl,
					link.daemonToken,
					AbortSignal.timeout(2500)
				);
				found = {
					daemonId: status.daemonId ?? link.daemonId,
					daemonUrl: link.daemonUrl,
					daemonToken: link.daemonToken
				};
				this.ariBaseUrl = status.resolved.ariBaseUrl || this.ariBaseUrl;
				break;
			} catch {
				// Try next saved daemon link.
			}
		}

		this.daemon = found;
		this.connecting = false;

		if (found) {
			this.attachSse(found);
			await this.refreshProject();
		}
	}

	async retryConnection(links?: UserDaemonLink[]) {
		await this.connectAndLoad(links ?? this.savedLinks, this.programSlug, this.projectId);
	}

	private attachSse(conn: ConnectedReviewDaemon) {
		this.unsubscribeSse?.();
		this.unsubscribeSse = subscribeDaemonEvents(conn.daemonUrl, conn.daemonToken, {
			onJob: (job) => {
				if (job.programSlug !== this.programSlug || job.projectId !== this.projectId) return;
				const active = job.status === 'queued' || job.status === 'running';
				if (job.kind === 'check') {
					this.activeCheckJob = active ? job : null;
				} else if (job.kind === 'triage') {
					this.activeTriageJob = active ? job : null;
				} else if (job.kind === 'chat') {
					this.activeChatJob = active ? job : null;
				}
				if (!active) {
					if (job.kind === 'triage' || job.kind === 'chat') {
						this.streamingText = '';
						this.streamingToolActivity = [];
						this.streamingStatus = null;
					}
					void invalidateAll();
					void this.refreshProject();
					if (job.status === 'cancelled') {
						toaster.info({
							title: `${job.kind === 'check' ? 'Checks' : job.kind === 'chat' ? 'Chat' : 'Triage'} cancelled`
						});
					} else if (job.status === 'failed' && job.error) {
						toaster.error({
							title: `${job.kind === 'check' ? 'Checks' : job.kind === 'chat' ? 'Chat' : 'Triage'} failed`,
							description: job.error
						});
					} else if (job.status === 'completed' && job.kind !== 'chat') {
						toaster.success({
							title: `${job.kind === 'check' ? 'Checks' : 'Triage'} finished`,
							description: job.summary ?? 'Updated results loaded.'
						});
					}
				}
			},
			onAcp: (ev) => {
				if (ev.programSlug !== this.programSlug || ev.projectId !== this.projectId) return;
				if (ev.kind === 'chunk') {
					this.streamingText += ev.text;
				} else if (ev.kind === 'tool') {
					this.streamingToolActivity = [...this.streamingToolActivity.slice(-11), ev.text];
				} else if (ev.kind === 'status') {
					this.streamingStatus = ev.text;
				} else if (ev.kind === 'commands' && Array.isArray(ev.commands)) {
					this.acpAvailableCommands = ev.commands;
				}
			},
			onDemo: (record) => {
				if (record.programSlug !== this.programSlug || record.projectId !== this.projectId) return;
				this.demoState = record.state;
			},
			onCoordinatorEvent: () => {
				void invalidateAll();
			}
		});
	}

	async refreshProject() {
		if (!this.daemon) return;
		this.loadingProject = true;
		this.projectError = null;
		try {
			const [projRes, readmeRes, sessionsRes, jobsRes, demosRes] = await Promise.all([
				getAriProject(
					this.daemon.daemonUrl,
					this.daemon.daemonToken,
					this.programSlug,
					this.projectId
				),
				getAriReadme(
					this.daemon.daemonUrl,
					this.daemon.daemonToken,
					this.programSlug,
					this.projectId
				).catch(() => null),
				getAcpSessions(
					this.daemon.daemonUrl,
					this.daemon.daemonToken,
					this.programSlug,
					this.projectId
				).catch(() => null),
				listDaemonJobs(this.daemon.daemonUrl, this.daemon.daemonToken).catch(() => ({ jobs: [] })),
				listDemos(this.daemon.daemonUrl, this.daemon.daemonToken).catch(() => ({ demos: [] }))
			]);

			this.ariBaseUrl = projRes.ariBaseUrl || this.ariBaseUrl;
			this.project = projRes.project;
			this.localAudit = projRes.localAudit;
			this.localRecommendation = projRes.localRecommendation;
			this.localDemoRecipe = projRes.demoRecipe;
			this.acpChecks = projRes.acpChecks;
			if (readmeRes) {
				this.readme = readmeRes.readme;
			}
			if (sessionsRes) {
				this.acpSessions = sessionsRes.sessions;
				this.acpConfigured = sessionsRes.configured;
				this.sandboxBackend = sessionsRes.sandboxBackend;
				this.acpAvailableCommands = sessionsRes.availableCommands ?? [];
			}

			const relevantJobs = jobsRes.jobs.filter(
				(j) =>
					j.programSlug === this.programSlug &&
					j.projectId === this.projectId &&
					(j.status === 'queued' || j.status === 'running')
			);
			this.activeCheckJob = relevantJobs.find((j) => j.kind === 'check') ?? null;
			this.activeTriageJob = relevantJobs.find((j) => j.kind === 'triage') ?? null;
			this.activeChatJob = relevantJobs.find((j) => j.kind === 'chat') ?? null;

			const demoRec = demosRes.demos.find(
				(d) => d.programSlug === this.programSlug && d.projectId === this.projectId
			);
			this.demoState = demoRec?.state ?? null;
		} catch (err) {
			this.projectError =
				err instanceof DaemonClientError
					? err.message
					: err instanceof Error
						? err.message
						: String(err);
		} finally {
			this.loadingProject = false;
		}
	}

	async runChecks(noCache = true) {
		if (!this.daemon) return;
		try {
			const res = await startCheckJob(this.daemon.daemonUrl, this.daemon.daemonToken, {
				programSlug: this.programSlug,
				projectId: this.projectId,
				noCache
			});
			this.activeCheckJob = res.job;
			toaster.info({ title: 'Checks started', description: 'Running static checks locally.' });
		} catch (err) {
			toaster.error({
				title: 'Could not start checks',
				description: err instanceof Error ? err.message : String(err)
			});
		}
	}

	async runTriage(
		opts: {
			takeover?: boolean;
			fresh?: boolean;
			noCache?: boolean;
			forceAcp?: boolean;
			feedbackPrompt?: string;
		} = {}
	): Promise<boolean> {
		if (!this.daemon) return false;
		this.streamingText = '';
		this.streamingToolActivity = [];
		this.streamingStatus = 'Starting triage...';
		try {
			const res = await startTriageJob(daemonUrlOrEmpty(this.daemon), this.daemon.daemonToken, {
				programSlug: this.programSlug,
				projectId: this.projectId,
				...opts
			});
			this.activeTriageJob = res.job;
			toaster.info({
				title: opts.feedbackPrompt ? 'Re-triage started' : 'Triage started',
				description: opts.feedbackPrompt
					? 'Sending your feedback and changes to the ACP agent.'
					: 'Running ASH triage locally.'
			});
			return true;
		} catch (err) {
			this.streamingStatus = null;
			toaster.error({
				title: 'Could not start triage',
				description: err instanceof Error ? err.message : String(err)
			});
			return false;
		}
	}

	async probeCommands(silent = false) {
		if (!this.daemon || this.probingCommands) return;
		this.probingCommands = true;
		try {
			const res = await probeAcpCommands(this.daemon.daemonUrl, this.daemon.daemonToken, {
				programSlug: this.programSlug,
				projectId: this.projectId
			});
			this.acpAvailableCommands = res.availableCommands ?? [];
			if (!silent) {
				toaster.info({
					title:
						this.acpAvailableCommands.length > 0
							? `Loaded ${this.acpAvailableCommands.length} ACP command${this.acpAvailableCommands.length === 1 ? '' : 's'}`
							: 'No slash commands advertised by this ACP agent'
				});
			}
		} catch (err) {
			if (!silent) {
				toaster.error({
					title: 'Could not refresh ACP commands',
					description: err instanceof Error ? err.message : String(err)
				});
			}
		} finally {
			this.probingCommands = false;
		}
	}

	async sendChatMessage(
		message: string,
		opts: { fresh?: boolean; takeover?: boolean } = {}
	): Promise<boolean> {
		if (!this.daemon) return false;
		const trimmed = message.trim();
		if (!trimmed) return false;
		this.streamingText = '';
		this.streamingToolActivity = [];
		this.streamingStatus = 'Sending message...';
		try {
			const res = await sendAcpChat(this.daemon.daemonUrl, this.daemon.daemonToken, {
				programSlug: this.programSlug,
				projectId: this.projectId,
				message: trimmed,
				...opts
			});
			this.activeChatJob = res.job;
			return true;
		} catch (err) {
			this.streamingStatus = null;
			toaster.error({
				title: 'Could not send message',
				description: err instanceof Error ? err.message : String(err)
			});
			return false;
		}
	}

	async launchDemo(
		overrides: {
			launchMode?: 'browser' | 'terminal' | 'gui' | 'none';
			url?: string;
			command?: string;
			browser?: 'default' | 'chromium';
			sandbox?: 'auto' | 'podman' | 'docker' | 'bottles' | 'host';
			bottleName?: string;
		} = {}
	) {
		if (!this.daemon) return;
		this.demoBusy = true;
		this.demoNote = null;
		try {
			const res = await startDemo(this.daemon.daemonUrl, this.daemon.daemonToken, {
				programSlug: this.programSlug,
				projectId: this.projectId,
				...overrides
			});
			this.demoState = res.demo.state;
			this.demoNote = res.note;
			toaster.success({ title: 'Demo launched', description: res.note ?? 'Running on your machine.' });
		} catch (err) {
			toaster.error({
				title: 'Could not launch demo',
				description: err instanceof Error ? err.message : String(err)
			});
		} finally {
			this.demoBusy = false;
		}
	}

	async cancelJob(jobId: string) {
		if (!this.daemon) return;
		try {
			await cancelDaemonJob(this.daemon.daemonUrl, this.daemon.daemonToken, jobId);
			if (this.activeCheckJob?.id === jobId) this.activeCheckJob = null;
			if (this.activeTriageJob?.id === jobId) {
				this.activeTriageJob = null;
				this.streamingText = '';
				this.streamingToolActivity = [];
				this.streamingStatus = null;
			}
			if (this.activeChatJob?.id === jobId) {
				this.activeChatJob = null;
				this.streamingText = '';
				this.streamingToolActivity = [];
				this.streamingStatus = null;
			}
			toaster.info({ title: 'Job cancelled' });
		} catch (err) {
			toaster.error({
				title: 'Could not cancel job',
				description: err instanceof Error ? err.message : String(err)
			});
		}
	}

	async clearProjectCache(): Promise<{ ok: boolean }> {
		if (!this.daemon) return { ok: false };
		try {
			await clearDaemonCache(this.daemon.daemonUrl, this.daemon.daemonToken, {
				programSlug: this.programSlug,
				projectId: this.projectId
			});
			this.localAudit = null;
			this.localRecommendation = null;
			this.localDemoRecipe = null;
			this.acpChecks = [];
			this.acpSessions = [];
			return { ok: true };
		} catch (err) {
			toaster.error({
				title: 'Could not clear local daemon cache',
				description: err instanceof Error ? err.message : String(err)
			});
			return { ok: false };
		}
	}

	async saveDraftToAri(draft: AriDecisionDraft): Promise<{ ok: true; ariUrl: string }> {
		if (!this.daemon) {
			throw new Error('Local daemon is not connected — make sure ash daemon is running.');
		}
		const res = await saveAriDraft(this.daemon.daemonUrl, this.daemon.daemonToken, {
			programSlug: this.programSlug,
			projectId: this.projectId,
			draft
		});
		void this.refreshProject();
		return res;
	}

	async stopDemo() {
		if (!this.daemon) return;
		this.demoBusy = true;
		try {
			const res = await stopDemo(this.daemon.daemonUrl, this.daemon.daemonToken, {
				programSlug: this.programSlug,
				projectId: this.projectId
			});
			this.demoState = res.demo.state;
			toaster.success({ title: 'Demo stopped' });
		} catch (err) {
			toaster.error({
				title: 'Could not stop demo',
				description: err instanceof Error ? err.message : String(err)
			});
		} finally {
			this.demoBusy = false;
		}
	}

	destroy() {
		this.unsubscribeSse?.();
		this.unsubscribeSse = null;
	}
}

export function setReviewContext(state: ReviewState): ReviewState {
	setContext(REVIEW_CTX_KEY, state);
	return state;
}

export function getReviewContext(): ReviewState {
	return getContext<ReviewState>(REVIEW_CTX_KEY);
}

function daemonUrlOrEmpty(d: ConnectedReviewDaemon): string {
	return d.daemonUrl;
}
