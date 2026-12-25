<script lang="ts">
	import { DEFAULT_DAEMON_PORT } from '@ash/shared';
	import { onMount } from 'svelte';
	import { ArrowRight, CheckCircle2, LoaderCircle, RefreshCw } from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import CopyCommandBox from '#lib/components/CopyCommandBox.svelte';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import StepHeader from '#lib/components/daemon/StepHeader.svelte';
	import {
		checkDaemonHealth,
		DaemonClientError,
		getAriPrograms,
		getDaemonStatus,
		normalizeLoopbackUrl,
		type DaemonStatusResponse
	} from '#lib/daemon-client';
	import { submitEnhancedAction } from '#lib/forms';
	import { toaster } from '#lib/toaster';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const defaultPort = String(DEFAULT_DAEMON_PORT);

	const initialPort = (() => {
		try {
			return new URL(data.draft.daemonUrl).port || defaultPort;
		} catch {
			return defaultPort;
		}
	})();

	let portInput = $state(initialPort);
	let checking = $state(false);
	let submitting = $state(false);
	let liveStatus = $state<DaemonStatusResponse | null>(null);
	let healthOk = $state(false);
	let unreachableUrl = $state<string | null>(null);
	let tokenMismatch = $state(false);
	let checkMessage = $state<string | null>(null);
	let lastCheckedAt = $state<string | null>(null);
	let submitError = $state<string | null>(null);
	let activeAbort: AbortController | null = null;

	const pairCommand = $derived(
		data.draft.pairingPayload
			? `ash daemon --pair ${data.draft.pairingPayload}`
			: `ash daemon${portInput && portInput !== defaultPort ? ` --port ${portInput}` : ''}`
	);

	const coordinatorConnected = $derived(Boolean(liveStatus?.coordinator.connected));
	const readyForNext = $derived(
		Boolean(liveStatus?.daemonId && coordinatorConnected) || data.draft.steps.pair.completed
	);

	const stage1Badge = $derived(data.draft.steps.pair.completed ? 'Paired' : undefined);
	const stage2Badge = $derived(healthOk && !coordinatorConnected ? 'Daemon Reachable' : undefined);
	const stage2BadgeTone = $derived<'warning'>('warning');

	const preconfiguredLabels = $derived.by(() => {
		if (!liveStatus) return [] as string[];
		const labels: string[] = [];
		if (liveStatus.secrets.ari.configured) labels.push('Ari cookie');
		if (liveStatus.resolved.daemon.enrolledPrograms.length > 0) {
			labels.push(`${liveStatus.resolved.daemon.enrolledPrograms.length} enrolled program(s)`);
		}
		if (liveStatus.resolved.acp) {
			labels.push(`ACP: ${liveStatus.resolved.acp.provider}/${liveStatus.resolved.acp.model}`);
		}
		if (liveStatus.resolved.decisions) {
			labels.push(`Decisions: ${liveStatus.resolved.decisions.provider}`);
		}
		if (liveStatus.config.runner?.bottleName || liveStatus.config.runner?.backend) {
			labels.push('Runner settings');
		}
		return labels;
	});

	async function pollOnce(manual = false) {
		if (!data.draft.daemonToken) return;
		if (checking && !manual) return;

		if (manual && activeAbort) {
			activeAbort.abort();
		}

		let baseUrl: string;
		try {
			baseUrl = normalizeLoopbackUrl(portInput || defaultPort);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			unreachableUrl = null;
			tokenMismatch = false;
			checkMessage = msg;
			if (manual) toaster.error({ title: 'Invalid port', description: msg });
			return;
		}

		const controller = new AbortController();
		activeAbort = controller;
		const startedAt = Date.now();
		checking = true;
		unreachableUrl = null;
		tokenMismatch = false;

		try {
			const health = await checkDaemonHealth(baseUrl, AbortSignal.any([
				controller.signal,
				AbortSignal.timeout(2000)
			]));
			healthOk = health.ok;

			try {
				const status = await getDaemonStatus(
					baseUrl,
					data.draft.daemonToken,
					AbortSignal.any([controller.signal, AbortSignal.timeout(2500)])
				);
				liveStatus = status;
				if (status.coordinator.connected) {
					checkMessage = null;
					if (manual) {
						toaster.success({
							title: 'Daemon connected',
							description: `Paired with ${status.daemonId ?? baseUrl}.`
						});
					}
				} else {
					checkMessage =
						status.coordinator.lastError ||
						'Local daemon is running, waiting for coordinator registration...';
					if (manual) {
						toaster.warning({
							title: 'Daemon reachable',
							description: checkMessage
						});
					}
				}
			} catch (statusErr) {
				if (statusErr instanceof DOMException && statusErr.name === 'AbortError') return;
				liveStatus = null;
				if (statusErr instanceof DaemonClientError && statusErr.status === 401) {
					tokenMismatch = true;
					checkMessage =
						'A daemon is running on this port, but its token does not match this pairing payload. Re-run the pairing command above.';
					if (manual) {
						toaster.warning({
							title: 'Daemon token mismatch',
							description: checkMessage
						});
					}
				} else {
					checkMessage =
						statusErr instanceof Error ? statusErr.message : 'Could not read daemon status.';
					if (manual) {
						toaster.warning({
							title: 'Daemon reachable',
							description: checkMessage
						});
					}
				}
			}
		} catch (err) {
			if (err instanceof DOMException && err.name === 'AbortError') return;
			healthOk = false;
			liveStatus = null;
			if (err instanceof DaemonClientError && err.unreachable) {
				unreachableUrl = baseUrl;
				checkMessage = null;
				if (manual) {
					toaster.error({
						title: 'Daemon not reachable',
						description: `Could not reach ${baseUrl}. Make sure ash daemon is running.`
					});
				}
			} else {
				checkMessage =
					err instanceof Error ? err.message : 'Waiting for daemon to respond...';
				if (manual) {
					toaster.error({ title: 'Check failed', description: checkMessage });
				}
			}
		} finally {
			if (activeAbort === controller) {
				if (manual) {
					const elapsed = Date.now() - startedAt;
					if (elapsed < 250) {
						await new Promise((r) => setTimeout(r, 250 - elapsed));
					}
				}
				activeAbort = null;
				checking = false;
				lastCheckedAt = new Date().toLocaleTimeString([], {
					hour: '2-digit',
					minute: '2-digit',
					second: '2-digit'
				});
			}
		}
	}

	onMount(() => {
		void pollOnce(false);
		const timer = setInterval(() => {
			if (!coordinatorConnected) {
				void pollOnce(false);
			}
		}, 2000);
		return () => {
			clearInterval(timer);
			activeAbort?.abort();
		};
	});

	async function handleComplete(actionUrl: URL) {
		submitError = null;
		submitting = true;
		try {
			let baseUrl = data.draft.daemonUrl;
			try {
				baseUrl = normalizeLoopbackUrl(portInput || defaultPort);
			} catch {
				// fallback to stored URL
			}
			const safeData = new FormData();
			safeData.set('daemonUrl', baseUrl);
			safeData.set('daemonId', liveStatus?.daemonId || data.draft.daemonId || '');
			safeData.set('platform', liveStatus?.platform || data.draft.steps.pair.platform || '');
			safeData.set('version', liveStatus?.version || data.draft.steps.pair.version || '');

			if (liveStatus) {
				const runnerCfg = liveStatus.config.runner;
				const pre = {
					ariCookieConfigured: liveStatus.secrets.ari.configured,
					ariBaseUrl: liveStatus.resolved.ariBaseUrl,
					enrolledPrograms: liveStatus.resolved.daemon.enrolledPrograms,
					defaultProgram: liveStatus.config.defaultProgram,
					backgroundTriageConcurrency: liveStatus.resolved.daemon.backgroundTriageConcurrency,
					acpProvider: liveStatus.resolved.acp?.provider,
					acpModel: liveStatus.resolved.acp?.model,
					decisionsProvider: liveStatus.resolved.decisions?.provider,
					decisionsEndpoint: liveStatus.resolved.decisions?.endpoint,
					decisionsModel: liveStatus.resolved.decisions?.model,
					runnerConfigured: Boolean(
						runnerCfg?.backend || runnerCfg?.browser || runnerCfg?.bottleName
					),
					runnerBackend: liveStatus.resolved.runner.backend,
					runnerBrowser: liveStatus.resolved.runner.browser,
					runnerBottleName: liveStatus.resolved.runner.bottleName
				};
				safeData.set('preconfiguredJson', JSON.stringify(pre));

				if (liveStatus.secrets.ari.configured && data.draft.daemonToken) {
					try {
						const ariPrograms = await getAriPrograms(baseUrl, data.draft.daemonToken);
						const names: Record<string, string> = {};
						for (const prog of ariPrograms.programs) {
							if (prog.id && prog.name) names[prog.id] = prog.name;
						}
						if (Object.keys(names).length > 0) {
							safeData.set('programNamesJson', JSON.stringify(names));
						}
					} catch {
						// Best-effort program name lookup.
					}
				}
			}

			const res = await submitEnhancedAction(actionUrl, safeData);
			if (res.type === 'failure') {
				submitError = String(res.data?.error ?? 'Could not complete pairing step.');
			}
		} finally {
			submitting = false;
		}
	}
</script>

<div class="space-y-6">
	<StepHeader title="Pair Your Local Daemon" completed={data.draft.steps.pair.completed} />

	<StageCard
		title={data.draft.steps.pair.completed ? 'Pairing Complete' : 'Run Pairing Command'}
		description={data.draft.steps.pair.completed
			? 'Your local daemon is already paired with this onboarding session. You can verify it stays online below.'
			: 'Run this command on your computer to pair your local daemon and register it with ASH.'}
		badge={stage1Badge}
		badgeTone="success"
	>
		<div class="space-y-4">
			<CopyCommandBox command={pairCommand} />

			<div class="space-y-2">
				<label for="daemon-port" class="label-text block text-xs font-medium">
					Local daemon port
				</label>
				<div class="flex flex-wrap items-center gap-3">
					<input
						id="daemon-port"
						type="text"
						inputmode="numeric"
						class="input h-10 w-32 font-mono text-sm"
						bind:value={portInput}
					/>
					<button
						type="button"
						class="btn preset-tonal-surface h-10"
						onclick={() => void pollOnce(true)}
						disabled={checking}
					>
						<RefreshCw class="h-4 w-4 {checking ? 'animate-spin' : ''}" />
						<span>{checking ? 'Checking...' : 'Check now'}</span>
					</button>
					{#if lastCheckedAt && !coordinatorConnected}
						<span class="text-surface-500 text-xs">Checked {lastCheckedAt}</span>
					{/if}
				</div>

				{#if unreachableUrl && !coordinatorConnected}
					<p class="text-surface-500 text-xs">
						Could not reach your local daemon at
						<span class="text-surface-700-300 font-mono">{unreachableUrl}</span>. Make sure
						<span class="text-surface-700-300 font-mono">ash daemon</span> is running.
					</p>
				{:else if tokenMismatch}
					<p class="text-warning-500 text-xs">{checkMessage}</p>
				{:else if checkMessage && !coordinatorConnected}
					<p class="text-surface-500 text-xs">{checkMessage}</p>
				{/if}
			</div>
		</div>
	</StageCard>

	<form
		method="POST"
		action="?/completePair"
		use:enhance={({ action, cancel }) => {
			cancel();
			void handleComplete(action);
		}}
	>
		<StageCard
			title="Live Daemon Detection"
			description="Automatically detects your running daemon and any existing CLI settings so you don't have to re-enter them."
			badge={stage2Badge}
			badgeTone={stage2BadgeTone}
		>
			{#if !liveStatus}
				<p class="text-surface-500 text-xs">Waiting for daemon to respond...</p>
				<div class="grid gap-3 sm:grid-cols-3">
					{#each ['Daemon ID', 'Platform & Version', 'Coordinator'] as label (label)}
						<div class="border-surface-200-800 space-y-2 rounded-lg border p-3.5">
							<div class="text-surface-500 text-[11px]">{label}</div>
							<div class="placeholder h-4 w-3/4 animate-pulse"></div>
						</div>
					{/each}
				</div>
				<div class="border-surface-200-800 space-y-2 rounded-lg border p-3.5">
					<div class="text-surface-500 text-[11px]">Detected CLI Settings</div>
					<div class="flex flex-wrap gap-2">
						<div class="placeholder h-6 w-24 animate-pulse rounded-full"></div>
						<div class="placeholder h-6 w-32 animate-pulse rounded-full"></div>
						<div class="placeholder h-6 w-28 animate-pulse rounded-full"></div>
					</div>
				</div>
			{:else}
				<div class="grid gap-3 sm:grid-cols-3">
					<div class="border-surface-200-800 space-y-1 rounded-lg border p-3.5">
						<div class="text-surface-500 text-[11px]">Daemon ID</div>
						<div class="truncate font-mono text-xs font-semibold">
							{liveStatus.daemonId ?? 'Pending registration'}
						</div>
					</div>
					<div class="border-surface-200-800 space-y-1 rounded-lg border p-3.5">
						<div class="text-surface-500 text-[11px]">Platform & Version</div>
						<div class="text-xs font-semibold">
							{liveStatus.platform} · v{liveStatus.version}
						</div>
					</div>
					<div class="border-surface-200-800 space-y-1 rounded-lg border p-3.5">
						<div class="text-surface-500 text-[11px]">Coordinator</div>
						<div class="flex items-center gap-1.5 text-xs font-semibold">
							{#if coordinatorConnected}
								<CheckCircle2 class="text-success-500 h-3.5 w-3.5" />
								<span>Connected</span>
							{:else}
								<LoaderCircle class="h-3.5 w-3.5 animate-spin" />
								<span>Connecting...</span>
							{/if}
						</div>
					</div>
				</div>

				<div class="border-surface-200-800 space-y-2 rounded-lg border p-3.5">
					<div class="text-surface-500 text-[11px]">Existing CLI Settings</div>
					{#if preconfiguredLabels.length === 0}
						<p class="text-surface-600-400 text-xs">
							No pre-existing CLI configuration detected — we'll walk you through it next.
						</p>
					{:else}
						<ul class="text-surface-700-300 list-disc space-y-1 pl-5 text-xs">
							{#each preconfiguredLabels as item (item)}
								<li>{item}</li>
							{/each}
						</ul>
					{/if}
				</div>
			{/if}

			{#if submitError}
				<p class="text-error-500 text-sm">{submitError}</p>
			{/if}

			<div class="flex items-center justify-end pt-2">
				<button
					type="submit"
					class="btn preset-filled-primary-500"
					disabled={!readyForNext || submitting}
				>
					{#if submitting}
						<LoaderCircle class="h-4 w-4 animate-spin" />
						<span>Continuing...</span>
					{:else}
						<span>Next</span>
						<ArrowRight class="h-4 w-4" />
					{/if}
				</button>
			</div>
		</StageCard>
	</form>
</div>
