<script lang="ts">
	import { DEFAULT_HORIZONS_BASE_URL } from '@ash/shared';
	import { CheckCircle2, LoaderCircle, Sparkles, Trash2 } from '@lucide/svelte';
	import { onDestroy, onMount } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import LocalDaemonBanner from '#lib/components/queue/LocalDaemonBanner.svelte';
	import {
		checkDaemonHealth,
		deleteHorizonsSecret,
		getAriPrograms,
		getDaemonStatus,
		listDaemonJobs,
		saveHorizonsSecret,
		startLearningJob,
		subscribeDaemonEvents,
		type DaemonJobSummary
	} from '#lib/daemon-client';
	import type { UserDaemonLink } from '#lib/server/onboarding';
	import { toaster } from '#lib/toaster';

	interface Props {
		daemonLinks: UserDaemonLink[];
		hasRegisteredDaemons: boolean;
		knownPrograms: Array<{ id: string; name: string }>;
		onRunningChange?: (running: boolean) => void;
	}

	let { daemonLinks, hasRegisteredDaemons, knownPrograms, onRunningChange }: Props = $props();

	let daemon = $state<{ daemonId: string; daemonUrl: string; daemonToken: string } | null>(null);
	let connecting = $state(true);
	let loadingPrograms = $state(false);
	let unsubscribeSse: (() => void) | null = null;

	let ariConfigured = $state(false);
	let horizonsConfigured = $state(false);
	let acpConfigured = $state<{ provider: string; model: string } | null>(null);

	let ariEnabled = $state(true);
	let ariPrograms = $state<Array<{ id: string; name: string }>>([]);
	let selectedAriPrograms = $state<string[]>([]);
	let ariLimit = $state(30);
	let ariMineOnly = $state(true);

	let horizonsEnabled = $state(false);
	let horizonsBaseUrl = $state(DEFAULT_HORIZONS_BASE_URL);
	let horizonsCookieInput = $state('');
	let horizonsMineOnly = $state(true);
	let horizonsLimit = $state(30);
	let savingHorizons = $state(false);

	let activeJob = $state<DaemonJobSummary | null>(null);
	let statusText = $state<string | null>(null);
	let starting = $state(false);
	const completedJobIds = new Set<string>();

	function handleLearnJobUpdate(job: DaemonJobSummary) {
		if (job.kind !== 'learn') return;
		const isRunning = job.status === 'queued' || job.status === 'running';
		if (isRunning) {
			activeJob = job;
			if (job.summary) statusText = job.summary;
			return;
		}
		if (activeJob?.id === job.id) {
			activeJob = null;
		}
		if (job.summary) statusText = job.summary;
		if (completedJobIds.has(job.id)) return;
		completedJobIds.add(job.id);
		if (job.status === 'completed') {
			toaster.success({
				title: 'Style analysis complete',
				description: job.summary ?? 'Your style profile has been updated.'
			});
			void invalidateAll();
		} else if (job.status === 'failed') {
			toaster.error({
				title: 'Style analysis failed',
				description: job.error ?? 'Check your daemon logs.'
			});
		}
	}

	async function syncLearnJobs(
		target: { daemonUrl: string; daemonToken: string },
		opts: { notifyIfFinishedId?: string } = {}
	) {
		try {
			const res = await listDaemonJobs(
				target.daemonUrl,
				target.daemonToken,
				AbortSignal.timeout(2500)
			);
			const runningLearn = res.jobs.find(
				(j) => j.kind === 'learn' && (j.status === 'queued' || j.status === 'running')
			);
			if (runningLearn) {
				handleLearnJobUpdate(runningLearn);
				return;
			}
			if (opts.notifyIfFinishedId) {
				const finished = res.jobs.find((j) => j.id === opts.notifyIfFinishedId);
				if (finished) {
					handleLearnJobUpdate(finished);
				}
			}
		} catch {
			// Ignore transient poll errors while SSE reconnects.
		}
	}

	async function connect() {
		connecting = true;
		unsubscribeSse?.();
		unsubscribeSse = null;

		let found: { daemonId: string; daemonUrl: string; daemonToken: string } | null = null;
		for (const link of daemonLinks) {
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
				ariConfigured = status.secrets.ari.configured;
				horizonsConfigured = Boolean(status.secrets.horizons?.configured);
				acpConfigured = status.resolved.acp;
				if (status.resolved.horizonsBaseUrl) {
					horizonsBaseUrl = status.resolved.horizonsBaseUrl;
				}
				if (selectedAriPrograms.length === 0 && status.resolved.daemon.enrolledPrograms.length > 0) {
					selectedAriPrograms = [...status.resolved.daemon.enrolledPrograms];
				}
				break;
			} catch {
				// try next link
			}
		}

		daemon = found;
		connecting = false;
		if (!found) return;

		if (ariConfigured) {
			loadingPrograms = true;
			try {
				const res = await getAriPrograms(found.daemonUrl, found.daemonToken);
				ariPrograms = res.programs.map((p) => ({ id: p.id, name: p.name }));
				if (selectedAriPrograms.length === 0 && res.enrolledPrograms.length > 0) {
					selectedAriPrograms = [...res.enrolledPrograms];
				}
			} catch {
				ariPrograms = [...knownPrograms];
			} finally {
				loadingPrograms = false;
			}
		} else {
			ariPrograms = [...knownPrograms];
		}

		await syncLearnJobs(found);

		unsubscribeSse = subscribeDaemonEvents(found.daemonUrl, found.daemonToken, {
			onJob: (job) => {
				handleLearnJobUpdate(job);
			},
			onAcp: (ev) => {
				if (ev.programSlug !== '__learning__') return;
				if (ev.kind === 'status') {
					statusText = ev.text;
				} else if (ev.kind === 'done' || ev.kind === 'error') {
					statusText = ev.text;
					if (daemon) {
						void syncLearnJobs(daemon, { notifyIfFinishedId: activeJob?.id });
					}
				}
			}
		});
	}

	onMount(() => {
		void connect();
	});

	onDestroy(() => {
		unsubscribeSse?.();
	});

	function toggleProgram(id: string) {
		if (selectedAriPrograms.includes(id)) {
			selectedAriPrograms = selectedAriPrograms.filter((x) => x !== id);
		} else {
			selectedAriPrograms = [...selectedAriPrograms, id];
		}
	}

	async function handleSaveHorizonsCookie() {
		if (!daemon || !horizonsCookieInput.trim()) return;
		savingHorizons = true;
		try {
			await saveHorizonsSecret(daemon.daemonUrl, daemon.daemonToken, {
				cookie: horizonsCookieInput.trim(),
				baseUrl: horizonsBaseUrl.trim() || DEFAULT_HORIZONS_BASE_URL,
				verify: true
			});
			horizonsConfigured = true;
			horizonsEnabled = true;
			horizonsCookieInput = '';
			toaster.success({ title: 'Horizons session saved' });
		} catch (err) {
			toaster.error({
				title: 'Could not verify Horizons cookie',
				description: err instanceof Error ? err.message : String(err)
			});
		} finally {
			savingHorizons = false;
		}
	}

	async function handleClearHorizonsCookie() {
		if (!daemon) return;
		savingHorizons = true;
		try {
			await deleteHorizonsSecret(daemon.daemonUrl, daemon.daemonToken);
			horizonsConfigured = false;
			horizonsEnabled = false;
			toaster.info({ title: 'Horizons session cleared' });
		} catch (err) {
			toaster.error({
				title: 'Could not clear Horizons cookie',
				description: err instanceof Error ? err.message : String(err)
			});
		} finally {
			savingHorizons = false;
		}
	}

	async function handleTrain() {
		if (!daemon) return;
		if (!ariEnabled && !horizonsEnabled) {
			toaster.error({ title: 'Enable Ari or Horizons to sample reviews.' });
			return;
		}
		if (ariEnabled && selectedAriPrograms.length === 0) {
			toaster.error({ title: 'Select at least one Ari program to sample.' });
			return;
		}
		starting = true;
		statusText = 'Starting review sampling…';
		try {
			const res = await startLearningJob(daemon.daemonUrl, daemon.daemonToken, {
				ari: ariEnabled
					? {
							enabled: true,
							programs: selectedAriPrograms,
							limit: Math.min(100, Math.max(1, Number(ariLimit) || 30)),
							mineOnly: ariMineOnly
						}
					: { enabled: false, programs: [], limit: 30, mineOnly: true },
				horizons: horizonsEnabled
					? {
							enabled: true,
							baseUrl: horizonsBaseUrl.trim() || DEFAULT_HORIZONS_BASE_URL,
							limit: Math.min(100, Math.max(1, Number(horizonsLimit) || 30)),
							mineOnly: horizonsMineOnly
						}
					: { enabled: false, limit: 30, mineOnly: true }
			});
			activeJob = res.job;
		} catch (err) {
			statusText = null;
			toaster.error({
				title: 'Could not start style sampling',
				description: err instanceof Error ? err.message : String(err)
			});
		} finally {
			starting = false;
		}
	}

	const running = $derived(starting || Boolean(activeJob));
	$effect(() => {
		onRunningChange?.(running);
	});
	$effect(() => {
		const target = daemon;
		const trackedId = activeJob?.id;
		if (!target || !trackedId) return;
		const timer = setInterval(() => {
			void syncLearnJobs(target, { notifyIfFinishedId: trackedId });
		}, 3000);
		return () => clearInterval(timer);
	});
	const canStart = $derived(
		Boolean(daemon) &&
			Boolean(acpConfigured) &&
			!running &&
			((ariEnabled && ariConfigured && selectedAriPrograms.length > 0) ||
				(horizonsEnabled && horizonsConfigured))
	);
</script>

<div class="space-y-4">
	{#if !connecting && !daemon}
		<LocalDaemonBanner
			connectedDaemon={null}
			connecting={false}
			{hasRegisteredDaemons}
			hasSavedLinks={daemonLinks.length > 0}
			connectAction="?/connectDaemon"
			onRetry={() => void connect()}
			onRefresh={() => void connect()}
			onConnected={() => void connect()}
		/>
	{/if}

	<div class="grid gap-4 lg:grid-cols-2">
		<StageCard
			title="Ari Past Reviews"
			description="Sample justifications, technical features, maker notes, and reject messages from Ari."
		>
			{#if connecting}
				<div class="space-y-4">
					<div class="flex items-center justify-between gap-2">
						<div class="placeholder h-4 w-36 animate-pulse"></div>
						<div class="placeholder h-5 w-5 animate-pulse rounded"></div>
					</div>
					<div class="space-y-2">
						<div class="placeholder h-3 w-32 animate-pulse"></div>
						<div class="flex flex-wrap gap-1.5">
							<div class="placeholder h-6 w-20 animate-pulse rounded-full"></div>
							<div class="placeholder h-6 w-28 animate-pulse rounded-full"></div>
							<div class="placeholder h-6 w-24 animate-pulse rounded-full"></div>
						</div>
					</div>
					<div class="grid gap-3 sm:grid-cols-2">
						<div class="space-y-1.5">
							<div class="placeholder h-3 w-24 animate-pulse"></div>
							<div class="placeholder h-10 w-full animate-pulse rounded-md"></div>
						</div>
						<div class="flex items-center gap-2 pt-5">
							<div class="placeholder h-5 w-5 animate-pulse rounded"></div>
							<div class="placeholder h-3.5 w-24 animate-pulse"></div>
						</div>
					</div>
				</div>
			{:else}
				<div class="space-y-4 text-sm">
					<label class="flex cursor-pointer items-center justify-between gap-2">
						<span class="font-medium">Include Ari reviews</span>
						<input type="checkbox" class="checkbox" bind:checked={ariEnabled} />
					</label>

					{#if !ariConfigured && daemon}
						<p class="text-warning-500 text-xs">
							Ari session cookie is not configured on your daemon yet.
						</p>
					{/if}

					<div class="space-y-2">
						<div class="text-surface-500 text-xs font-medium">Programs to sample</div>
						{#if loadingPrograms}
							<div class="flex flex-wrap gap-1.5">
								<div class="placeholder h-6 w-20 animate-pulse rounded-full"></div>
								<div class="placeholder h-6 w-28 animate-pulse rounded-full"></div>
								<div class="placeholder h-6 w-24 animate-pulse rounded-full"></div>
							</div>
						{:else if ariPrograms.length === 0}
							<p class="text-surface-500 text-xs">Connect a daemon with Ari configured to load programs.</p>
						{:else}
							<div class="flex flex-wrap gap-1.5">
								{#each ariPrograms as prog (prog.id)}
									{@const active = selectedAriPrograms.includes(prog.id)}
									<button
										type="button"
										class="badge text-xs transition-colors {active
											? 'preset-filled-primary-500'
											: 'preset-tonal-surface'}"
										onclick={() => toggleProgram(prog.id)}
									>
										{prog.name}
									</button>
								{/each}
							</div>
						{/if}
					</div>

					<div class="grid gap-3 sm:grid-cols-2">
						<label class="label space-y-1">
							<span class="label-text text-xs">Sample count</span>
							<input
								type="number"
								min="5"
								max="100"
								class="input text-sm"
								bind:value={ariLimit}
							/>
						</label>
						<label class="flex cursor-pointer items-center gap-2 pt-5 text-xs">
							<input type="checkbox" class="checkbox" bind:checked={ariMineOnly} />
							<span>Only my reviews</span>
						</label>
					</div>
				</div>
			{/if}
		</StageCard>

		<StageCard
			title="Horizons Past Reviews"
			description="Sample reviewer analyses and maker notes from Horizons. Technical features are skipped (Ari only)."
		>
			{#if connecting}
				<div class="space-y-4">
					<div class="flex items-center justify-between gap-2">
						<div class="placeholder h-4 w-44 animate-pulse"></div>
						<div class="placeholder h-5 w-5 animate-pulse rounded"></div>
					</div>
					<div class="space-y-1.5">
						<div class="placeholder h-3 w-24 animate-pulse"></div>
						<div class="placeholder h-10 w-full animate-pulse rounded-md"></div>
					</div>
					<div class="space-y-1.5">
						<div class="placeholder h-3 w-40 animate-pulse"></div>
						<div class="flex gap-2">
							<div class="placeholder h-9 flex-1 animate-pulse rounded-md"></div>
							<div class="placeholder h-9 w-24 shrink-0 animate-pulse rounded-md"></div>
						</div>
					</div>
					<div class="grid gap-3 sm:grid-cols-2">
						<div class="space-y-1.5">
							<div class="placeholder h-3 w-24 animate-pulse"></div>
							<div class="placeholder h-10 w-full animate-pulse rounded-md"></div>
						</div>
						<div class="flex items-center gap-2 pt-5">
							<div class="placeholder h-5 w-5 animate-pulse rounded"></div>
							<div class="placeholder h-3.5 w-24 animate-pulse"></div>
						</div>
					</div>
				</div>
			{:else}
				<div class="space-y-4 text-sm">
					<label class="flex cursor-pointer items-center justify-between gap-2">
						<span class="font-medium">Include Horizons reviews</span>
						<input type="checkbox" class="checkbox" bind:checked={horizonsEnabled} />
					</label>

					<label class="label space-y-1">
						<span class="label-text text-xs">Horizons URL</span>
						<input
							type="url"
							class="input text-sm"
							placeholder={DEFAULT_HORIZONS_BASE_URL}
							bind:value={horizonsBaseUrl}
						/>
					</label>

					<div class="space-y-1.5">
						<div class="flex items-center justify-between gap-2 text-xs">
							<span class="text-surface-500 font-medium">Session cookie (sessionId)</span>
							{#if horizonsConfigured}
								<span class="text-success-500 inline-flex items-center gap-1 font-medium">
									<CheckCircle2 class="h-3.5 w-3.5" />
									<span>Saved</span>
								</span>
							{/if}
						</div>
						<div class="flex gap-2">
							<input
								type="password"
								class="input flex-1 text-xs"
								placeholder={horizonsConfigured
									? 'Enter a new sessionId cookie to replace…'
									: 'sessionId=… or raw cookie value'}
								bind:value={horizonsCookieInput}
							/>
							<button
								type="button"
								class="btn btn-sm preset-tonal-primary shrink-0"
								disabled={!daemon || savingHorizons || !horizonsCookieInput.trim()}
								onclick={() => void handleSaveHorizonsCookie()}
							>
								{savingHorizons ? 'Saving…' : 'Verify & save'}
							</button>
							{#if horizonsConfigured}
								<button
									type="button"
									class="btn btn-sm preset-tonal-surface shrink-0"
									disabled={!daemon || savingHorizons}
									onclick={() => void handleClearHorizonsCookie()}
									title="Clear saved Horizons cookie"
								>
									<Trash2 class="h-3.5 w-3.5" />
								</button>
							{/if}
						</div>
					</div>

					<div class="grid gap-3 sm:grid-cols-2">
						<label class="label space-y-1">
							<span class="label-text text-xs">Sample count</span>
							<input
								type="number"
								min="5"
								max="100"
								class="input text-sm"
								bind:value={horizonsLimit}
							/>
						</label>
						<label class="flex cursor-pointer items-center gap-2 pt-5 text-xs">
							<input type="checkbox" class="checkbox" bind:checked={horizonsMineOnly} />
							<span>Only my reviews</span>
						</label>
					</div>
				</div>
			{/if}
		</StageCard>
	</div>

	<div class="flex flex-wrap items-center justify-between gap-3">
		{#if connecting}
			<div class="placeholder h-4 w-56 animate-pulse"></div>
			<div class="placeholder h-10 w-48 animate-pulse rounded-md"></div>
		{:else}
			<div class="text-surface-500 text-xs">
				{#if statusText}
					{statusText}
				{:else if daemon && !acpConfigured}
					Configure an ACP provider & model on your daemon to analyze sampled reviews.
				{:else if acpConfigured}
					Uses {acpConfigured.provider} / {acpConfigured.model} to distill your writing style.
				{/if}
			</div>

			<button
				type="button"
				class="btn preset-filled-primary-500"
				disabled={!canStart}
				onclick={() => void handleTrain()}
			>
				{#if running}
					<LoaderCircle class="h-4 w-4 animate-spin" />
					<span>Analyzing…</span>
				{:else}
					<Sparkles class="h-4 w-4" />
					<span>Sample & Analyze Style</span>
				{/if}
			</button>
		{/if}
	</div>
</div>
