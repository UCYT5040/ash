import type {
	AcpAvailableCommand,
	AcpSession,
	AnalyzeEditsRequest,
	AriDecisionDraft,
	AriProgramQueue,
	AriProject,
	AriProjectReadme,
	AuditBundle,
	CheckEvidence,
	DemoRecipe,
	DemoState,
	LearningTrainRequest,
	Recommendation,
	TranscriptEntry
} from '@ash/shared';

export class DaemonClientError extends Error {
	readonly status?: number;
	readonly unreachable: boolean;

	constructor(message: string, opts: { status?: number; unreachable?: boolean } = {}) {
		super(message);
		this.name = 'DaemonClientError';
		this.status = opts.status;
		this.unreachable = Boolean(opts.unreachable);
	}
}

export interface DaemonHealthResponse {
	ok: boolean;
	version: string;
	daemonId: string | null;
	port: number;
	coordinatorConnected: boolean;
}

export interface SecretStatusSummary {
	configured: boolean;
	source: 'env' | 'keychain' | 'file' | null;
}

export interface DaemonConfigResponse {
	config: {
		ariBaseUrl?: string;
		defaultProgram?: string;
		decisions?: {
			provider?: 'jev' | 'gemini';
			endpoint?: string;
			model?: string;
		};
		runner?: {
			backend?: 'auto' | 'podman' | 'docker' | 'bottles' | 'host';
			defaultImage?: string;
			memoryLimit?: string;
			cpuLimit?: number;
			pidsLimit?: number;
			terminal?: string;
			browser?: 'default' | 'chromium';
			chromiumPath?: string;
			bottleName?: string;
		};
		acp?: {
			provider?: 'opencode' | 'antigravity' | 'claude' | 'grok';
			model?: string;
		};
		coordinator?: {
			url?: string;
			daemonId?: string;
			reviewerId?: string;
		};
		daemon?: {
			port?: number;
			allowedOrigins?: string[];
			enrolledPrograms?: string[];
			backgroundTriageConcurrency?: number;
			backgroundMode?: 'triage' | 'checks';
		};
	};
	resolved: {
		ariBaseUrl: string;
		horizonsBaseUrl?: string;
		decisions: { provider: 'jev' | 'gemini'; endpoint: string; model: string } | null;
		runner: {
			backend: 'auto' | 'podman' | 'docker' | 'bottles' | 'host';
			defaultImage?: string;
			memoryLimit: string;
			cpuLimit: number;
			pidsLimit: number;
			terminal?: string;
			browser: 'default' | 'chromium';
			chromiumPath?: string;
			bottleName?: string;
		};
		acp: { provider: 'opencode' | 'antigravity' | 'claude' | 'grok'; model: string } | null;
		coordinator: { url: string; daemonId: string; reviewerId: string } | null;
		daemon: {
			port: number;
			allowedOrigins: string[];
			enrolledPrograms: string[];
			backgroundTriageConcurrency: number;
			backgroundMode: 'triage' | 'checks';
		};
	};
	secrets: {
		ari: SecretStatusSummary;
		horizons?: SecretStatusSummary;
		decisionsJev: SecretStatusSummary;
		decisionsGemini: SecretStatusSummary;
		coordinator: SecretStatusSummary;
	};
}

export interface DaemonStatusResponse extends DaemonConfigResponse {
	daemonId: string | null;
	version: string;
	platform: string;
	port: number;
	coordinator: {
		configured: boolean;
		connected: boolean;
		sseConnected: boolean;
		url: string | null;
		daemonId: string | null;
		reviewerId: string | null;
		lastHeartbeatAt: string | null;
		lastError: string | null;
	};
	backgroundTriage: {
		enabled: boolean;
		mode?: 'triage' | 'checks';
		enrolledPrograms: string[];
		concurrency: number;
		activeBackground: number;
		totalJobs: number;
	};
	activeDemos: number;
}

export interface DoctorReportResponse {
	ok: boolean;
	checks: Array<{
		name: string;
		status: 'ok' | 'warn' | 'fail';
		detail: string;
	}>;
}

export interface AriProgramSummary {
	id: string;
	name: string;
	color?: string;
	iconUrl?: string;
	cardBgUrl?: string;
	pending?: number;
	firstWaitingId?: string | null;
	member?: boolean;
}

export interface AriProgramsResponse {
	programs: AriProgramSummary[];
	enrolledPrograms: string[];
}

export interface AcpProviderDetection {
	id: 'opencode' | 'antigravity' | 'claude' | 'grok';
	label: string;
	binary: string;
	binaryPath: string;
	supportsModelList: boolean;
}

export interface AcpCapabilitiesResponse {
	providers: AcpProviderDetection[];
	configured: { provider: 'opencode' | 'antigravity' | 'claude' | 'grok'; model: string } | null;
	models?: string[];
}

export interface BottleSummary {
	name: string;
	sandboxed?: boolean;
}

export interface BottlesCapabilitiesResponse {
	cli: { mode: 'native' | 'flatpak'; prefix: string[] } | null;
	bottles: BottleSummary[];
	configuredBottle: string | null;
}

export function normalizeLoopbackUrl(rawPortOrUrl: string | number): string {
	const text = String(rawPortOrUrl).trim();
	if (/^\d+$/.test(text)) {
		const port = Number.parseInt(text, 10);
		if (port < 1024 || port > 65535) {
			throw new DaemonClientError('Daemon port must be between 1024 and 65535.');
		}
		return `http://127.0.0.1:${port}`;
	}
	try {
		const parsed = new URL(text);
		if (
			parsed.protocol !== 'http:' ||
			(parsed.hostname !== '127.0.0.1' &&
				parsed.hostname !== 'localhost' &&
				parsed.hostname !== '[::1]')
		) {
			throw new DaemonClientError('Daemon URL must use http://127.0.0.1 or http://localhost.');
		}
		return parsed.origin;
	} catch (err) {
		if (err instanceof DaemonClientError) throw err;
		throw new DaemonClientError(`Invalid daemon port or URL "${text}".`);
	}
}

async function daemonFetch<T>(
	baseUrl: string,
	path: string,
	options: {
		method?: string;
		token?: string;
		body?: unknown;
		signal?: AbortSignal;
	} = {}
): Promise<T> {
	const url = `${baseUrl.replace(/\/+$/, '')}${path}`;
	const headers: Record<string, string> = {};
	if (options.token) {
		headers.authorization = `Bearer ${options.token}`;
	}
	if (options.body !== undefined) {
		headers['content-type'] = 'application/json';
	}

	let response: Response;
	try {
		response = await fetch(url, {
			method: options.method ?? 'GET',
			headers,
			cache: 'no-store',
			body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
			signal: options.signal
		});
	} catch (err) {
		if (err instanceof DOMException && err.name === 'AbortError') {
			throw err;
		}
		throw new DaemonClientError(
			`Could not reach your local daemon at ${baseUrl}. Make sure ash daemon is running.`,
			{ unreachable: true }
		);
	}

	let data: unknown = null;
	const text = await response.text();
	if (text) {
		try {
			data = JSON.parse(text);
		} catch {
			data = null;
		}
	}

	if (!response.ok) {
		const message =
			data && typeof data === 'object' && 'error' in data && typeof data.error === 'string'
				? data.error
				: `Local daemon returned HTTP ${response.status}.`;
		throw new DaemonClientError(message, { status: response.status });
	}

	return data as T;
}

export function checkDaemonHealth(
	baseUrl: string,
	signal?: AbortSignal
): Promise<DaemonHealthResponse> {
	return daemonFetch<DaemonHealthResponse>(baseUrl, '/health', { signal });
}

export function getDaemonStatus(
	baseUrl: string,
	token: string,
	signal?: AbortSignal
): Promise<DaemonStatusResponse> {
	return daemonFetch<DaemonStatusResponse>(baseUrl, '/api/status', { token, signal });
}

export function getDaemonDoctor(
	baseUrl: string,
	token: string,
	signal?: AbortSignal
): Promise<DoctorReportResponse> {
	return daemonFetch<DoctorReportResponse>(baseUrl, '/api/doctor', { token, signal });
}

export function getDaemonConfig(
	baseUrl: string,
	token: string,
	signal?: AbortSignal
): Promise<DaemonConfigResponse> {
	return daemonFetch<DaemonConfigResponse>(baseUrl, '/api/config', { token, signal });
}

export function patchDaemonConfig(
	baseUrl: string,
	token: string,
	patch: Record<string, unknown>
): Promise<DaemonConfigResponse> {
	return daemonFetch<DaemonConfigResponse>(baseUrl, '/api/config', {
		method: 'PATCH',
		token,
		body: patch
	});
}

export function saveAriSecret(
	baseUrl: string,
	token: string,
	cookie: string,
	verify = true
): Promise<{ ok: true; backend: 'keychain' | 'file'; warning: string | null }> {
	return daemonFetch(baseUrl, '/api/secrets/ari', {
		method: 'PUT',
		token,
		body: { cookie, verify }
	});
}

export function saveHorizonsSecret(
	baseUrl: string,
	token: string,
	body: { cookie: string; baseUrl?: string; verify?: boolean }
): Promise<{ ok: true; backend: 'keychain' | 'file'; warning: string | null }> {
	return daemonFetch(baseUrl, '/api/secrets/horizons', {
		method: 'PUT',
		token,
		body
	});
}

export function deleteHorizonsSecret(
	baseUrl: string,
	token: string
): Promise<{ ok: true }> {
	return daemonFetch(baseUrl, '/api/secrets/horizons', {
		method: 'DELETE',
		token
	});
}

export function startLearningJob(
	baseUrl: string,
	token: string,
	body: LearningTrainRequest
): Promise<{ ok: true; job: DaemonJobSummary }> {
	return daemonFetch<{ ok: true; job: DaemonJobSummary }>(baseUrl, '/api/learning/train', {
		method: 'POST',
		token,
		body
	});
}

export function startAnalyzeEditsJob(
	baseUrl: string,
	token: string,
	body: AnalyzeEditsRequest
): Promise<{ ok: true; job: DaemonJobSummary }> {
	return daemonFetch<{ ok: true; job: DaemonJobSummary }>(
		baseUrl,
		'/api/learning/analyze-edits',
		{
			method: 'POST',
			token,
			body
		}
	);
}

export function getAriPrograms(baseUrl: string, token: string): Promise<AriProgramsResponse> {
	return daemonFetch<AriProgramsResponse>(baseUrl, '/api/ari/programs', { token });
}

export function getAcpCapabilities(
	baseUrl: string,
	token: string,
	modelsFor?: string
): Promise<AcpCapabilitiesResponse> {
	const qs = modelsFor ? `?models=${encodeURIComponent(modelsFor)}` : '';
	return daemonFetch<AcpCapabilitiesResponse>(baseUrl, `/api/capabilities/acp${qs}`, { token });
}

export function saveDecisionsSecret(
	baseUrl: string,
	token: string,
	provider: 'jev' | 'gemini',
	apiKey: string
): Promise<{ ok: true; backend: 'keychain' | 'file'; warning: string | null }> {
	return daemonFetch(baseUrl, '/api/secrets/decisions', {
		method: 'PUT',
		token,
		body: { provider, apiKey }
	});
}

export function deleteDecisionsSecret(
	baseUrl: string,
	token: string,
	provider: 'jev' | 'gemini'
): Promise<{ ok: true }> {
	return daemonFetch(baseUrl, `/api/secrets/decisions/${provider}`, {
		method: 'DELETE',
		token
	});
}

export function getBottlesCapabilities(
	baseUrl: string,
	token: string
): Promise<BottlesCapabilitiesResponse> {
	return daemonFetch<BottlesCapabilitiesResponse>(baseUrl, '/api/capabilities/bottles', { token });
}

export type AriQueueRow = AriProgramQueue['rows'][number];

export interface AriQueueResponse {
	program: string;
	ariBaseUrl: string;
	queue: AriProgramQueue;
}

export interface DaemonJobSummary {
	id: string;
	kind: 'check' | 'triage' | 'chat' | 'learn';
	source: 'manual' | 'background';
	programSlug: string;
	projectId: string;
	status: 'queued' | 'running' | 'completed' | 'failed' | 'skipped' | 'cancelled';
	startedAt: string;
	finishedAt: string | null;
	error: string | null;
	summary: string | null;
}

export function getAriQueue(
	baseUrl: string,
	token: string,
	params: {
		program: string;
		page?: number;
		sort?: 'oldest' | 'hours';
		track?: 'software' | 'hardware';
	},
	signal?: AbortSignal
): Promise<AriQueueResponse> {
	const qs = new URLSearchParams({ program: params.program });
	if (params.page !== undefined) qs.set('page', String(params.page));
	if (params.sort) qs.set('sort', params.sort);
	if (params.track) qs.set('track', params.track);
	return daemonFetch<AriQueueResponse>(baseUrl, `/api/ari/queue?${qs.toString()}`, {
		token,
		signal
	});
}

export function listDaemonJobs(
	baseUrl: string,
	token: string,
	signal?: AbortSignal
): Promise<{ jobs: DaemonJobSummary[] }> {
	return daemonFetch<{ jobs: DaemonJobSummary[] }>(baseUrl, '/api/jobs', { token, signal });
}

export function startTriageJob(
	baseUrl: string,
	token: string,
	body: {
		programSlug: string;
		projectId: string;
		takeover?: boolean;
		fresh?: boolean;
		noCache?: boolean;
		forceAcp?: boolean;
		feedbackPrompt?: string;
	}
): Promise<{ ok: true; job: DaemonJobSummary }> {
	return daemonFetch<{ ok: true; job: DaemonJobSummary }>(baseUrl, '/api/triage/run', {
		method: 'POST',
		token,
		body
	});
}

export function cancelDaemonJob(
	baseUrl: string,
	token: string,
	jobId: string
): Promise<{ ok: true; job: DaemonJobSummary }> {
	return daemonFetch<{ ok: true; job: DaemonJobSummary }>(
		baseUrl,
		`/api/jobs/${encodeURIComponent(jobId)}/cancel`,
		{ method: 'POST', token }
	);
}

export function clearDaemonCache(
	baseUrl: string,
	token: string,
	body: { programSlug?: string; projectId?: string } = {}
): Promise<{
	ok: true;
	scope: 'project' | 'all';
	deleted: {
		audits: number;
		sessions: number;
		recommendations: number;
		checks: number;
		recipes: number;
	};
}> {
	return daemonFetch(baseUrl, '/api/cache/clear', {
		method: 'POST',
		token,
		body
	});
}

export interface AcpCheckResultRecord {
	sessionId: string;
	checkId: string;
	status: 'pass' | 'fail' | 'warn' | 'skip' | 'error';
	severity: 'info' | 'warning' | 'blocker';
	summary: string;
	evidence?: CheckEvidence[];
	updatedAt: string;
}

export type AcpSessionWithEntries = AcpSession & { entries: TranscriptEntry[] };

export interface AcpSessionsResponse {
	program: string;
	projectId: string;
	configured: { provider: string; model: string } | null;
	sandboxBackend: string;
	availableCommands: AcpAvailableCommand[];
	sessions: AcpSessionWithEntries[];
}

export interface AcpStreamEvent {
	kind: 'chunk' | 'tool' | 'status' | 'commands' | 'done' | 'error';
	programSlug: string;
	projectId: string;
	sessionId?: string;
	text: string;
	commands?: AcpAvailableCommand[];
}

export function probeAcpCommands(
	baseUrl: string,
	token: string,
	body: { programSlug: string; projectId: string }
): Promise<{ ok: true; availableCommands: AcpAvailableCommand[] }> {
	return daemonFetch<{ ok: true; availableCommands: AcpAvailableCommand[] }>(
		baseUrl,
		'/api/acp/commands',
		{
			method: 'POST',
			token,
			body
		}
	);
}

export function getAcpSessions(
	baseUrl: string,
	token: string,
	program: string,
	id: string,
	signal?: AbortSignal
): Promise<AcpSessionsResponse> {
	const qs = new URLSearchParams({ program, id });
	return daemonFetch<AcpSessionsResponse>(baseUrl, `/api/acp/sessions?${qs.toString()}`, {
		token,
		signal
	});
}

export function sendAcpChat(
	baseUrl: string,
	token: string,
	body: {
		programSlug: string;
		projectId: string;
		message: string;
		fresh?: boolean;
		takeover?: boolean;
	}
): Promise<{ ok: true; job: DaemonJobSummary }> {
	return daemonFetch<{ ok: true; job: DaemonJobSummary }>(baseUrl, '/api/acp/chat', {
		method: 'POST',
		token,
		body
	});
}

export interface AriProjectResponse {
	program: string;
	projectId: string;
	ariBaseUrl: string;
	project: AriProject;
	localAudit: AuditBundle | null;
	localRecommendation: Recommendation | null;
	demoRecipe: DemoRecipe | null;
	acpChecks: AcpCheckResultRecord[];
}

export interface AriReadmeResponse {
	program: string;
	projectId: string;
	readme: AriProjectReadme;
}

export interface DemoRecordSummary {
	programSlug: string;
	projectId: string;
	state: DemoState;
	updatedAt?: string;
}

export function getAriProject(
	baseUrl: string,
	token: string,
	program: string,
	id: string,
	signal?: AbortSignal
): Promise<AriProjectResponse> {
	const qs = new URLSearchParams({ program, id });
	return daemonFetch<AriProjectResponse>(baseUrl, `/api/ari/project?${qs.toString()}`, {
		token,
		signal
	});
}

export function getAriReadme(
	baseUrl: string,
	token: string,
	program: string,
	id: string,
	signal?: AbortSignal
): Promise<AriReadmeResponse> {
	const qs = new URLSearchParams({ program, id });
	return daemonFetch<AriReadmeResponse>(baseUrl, `/api/ari/readme?${qs.toString()}`, {
		token,
		signal
	});
}

export function saveAriDraft(
	baseUrl: string,
	token: string,
	body: { programSlug: string; projectId: string; draft: AriDecisionDraft }
): Promise<{ ok: true; ariUrl: string }> {
	return daemonFetch<{ ok: true; ariUrl: string }>(baseUrl, '/api/ari/draft', {
		method: 'POST',
		token,
		body
	});
}

export function startCheckJob(
	baseUrl: string,
	token: string,
	body: { programSlug: string; projectId: string; noCache?: boolean }
): Promise<{ ok: true; job: DaemonJobSummary }> {
	return daemonFetch<{ ok: true; job: DaemonJobSummary }>(baseUrl, '/api/checks/run', {
		method: 'POST',
		token,
		body
	});
}

export function listDemos(
	baseUrl: string,
	token: string,
	signal?: AbortSignal
): Promise<{ demos: DemoRecordSummary[] }> {
	return daemonFetch<{ demos: DemoRecordSummary[] }>(baseUrl, '/api/demos', { token, signal });
}

export function startDemo(
	baseUrl: string,
	token: string,
	body: {
		programSlug: string;
		projectId: string;
		launchMode?: 'browser' | 'terminal' | 'gui' | 'none';
		url?: string;
		command?: string;
		browser?: 'default' | 'chromium';
		sandbox?: 'auto' | 'podman' | 'docker' | 'bottles' | 'host';
		bottleName?: string;
	}
): Promise<{ ok: true; demo: DemoRecordSummary; note: string | null }> {
	return daemonFetch<{ ok: true; demo: DemoRecordSummary; note: string | null }>(
		baseUrl,
		'/api/demos/start',
		{ method: 'POST', token, body }
	);
}

export function stopDemo(
	baseUrl: string,
	token: string,
	body: { programSlug: string; projectId: string }
): Promise<{ ok: true; demo: DemoRecordSummary }> {
	return daemonFetch<{ ok: true; demo: DemoRecordSummary }>(baseUrl, '/api/demos/stop', {
		method: 'POST',
		token,
		body
	});
}

export function subscribeDaemonEvents(
	baseUrl: string,
	token: string,
	handlers: {
		onJob?: (job: DaemonJobSummary) => void;
		onDemo?: (record: DemoRecordSummary) => void;
		onAcp?: (event: AcpStreamEvent) => void;
		onCoordinatorEvent?: (event: unknown) => void;
		onError?: () => void;
	}
): () => void {
	const abort = new AbortController();
	const url = `${baseUrl.replace(/\/+$/, '')}/api/events`;

	void (async () => {
		let attempt = 0;
		while (!abort.signal.aborted) {
			try {
				const res = await fetch(url, {
					headers: { authorization: `Bearer ${token}` },
					cache: 'no-store',
					signal: abort.signal
				});
				if (!res.ok || !res.body) {
					handlers.onError?.();
				} else {
					attempt = 0;
					const reader = res.body.getReader();
					const decoder = new TextDecoder();
					let buffer = '';

					while (!abort.signal.aborted) {
						const { value, done } = await reader.read();
						if (done) break;
						buffer += decoder.decode(value, { stream: true });

						while (true) {
							const sep = buffer.indexOf('\n\n');
							if (sep === -1) break;
							const frame = buffer.slice(0, sep);
							buffer = buffer.slice(sep + 2);

							let eventName = '';
							const dataLines: string[] = [];
							for (const line of frame.split(/\r?\n/)) {
								if (line.startsWith('event:')) eventName = line.slice(6).trim();
								else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
							}
							if (!eventName || dataLines.length === 0) continue;
							try {
								const payload = JSON.parse(dataLines.join('\n')) as unknown;
								if (eventName === 'job') {
									handlers.onJob?.(payload as DaemonJobSummary);
								} else if (eventName === 'demo') {
									handlers.onDemo?.(payload as DemoRecordSummary);
								} else if (eventName === 'acp') {
									handlers.onAcp?.(payload as AcpStreamEvent);
								} else if (eventName === 'coordinator.event') {
									handlers.onCoordinatorEvent?.(payload);
								}
							} catch {
								// ignore malformed event payload
							}
						}
					}
				}
			} catch {
				if (!abort.signal.aborted) handlers.onError?.();
			}

			if (abort.signal.aborted) break;
			const delayMs = Math.min(5000, 1000 * Math.pow(2, attempt));
			attempt += 1;
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, delayMs);
				abort.signal.addEventListener(
					'abort',
					() => {
						clearTimeout(timer);
						resolve();
					},
					{ once: true }
				);
			});
		}
	})();

	return () => abort.abort();
}

export async function disconnectDaemonCoordinator(baseUrl: string, token: string): Promise<void> {
	try {
		await daemonFetch(baseUrl, '/api/secrets/coordinator', {
			method: 'DELETE',
			token,
			signal: AbortSignal.timeout(2500)
		});
	} catch {
		// Best-effort cleanup during cancel.
	}
}
