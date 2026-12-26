<script lang="ts">
	import { onMount } from 'svelte';
	import {
		ArrowLeft,
		Cpu,
		LoaderCircle,
		RefreshCw,
		Server,
		Shield,
		ShieldAlert,
		Trash2
	} from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import ActiveJobsPanel from '#lib/components/ActiveJobsPanel.svelte';
	import AcpConfigForms from '#lib/components/daemon/AcpConfigForms.svelte';
	import AriConfigForms from '#lib/components/daemon/AriConfigForms.svelte';
	import DecisionsConfigForms from '#lib/components/daemon/DecisionsConfigForms.svelte';
	import RunnerConfigForm from '#lib/components/daemon/RunnerConfigForm.svelte';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import {
		cancelDaemonJob,
		checkDaemonHealth,
		clearDaemonCache,
		disconnectDaemonCoordinator,
		getDaemonStatus,
		listDaemonJobs,
		subscribeDaemonEvents,
		type DaemonJobSummary,
		type DaemonStatusResponse
	} from '#lib/daemon-client';
	import { submitEnhancedAction } from '#lib/forms';
	import { toaster } from '#lib/toaster';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	type TabId = 'overview' | 'ari' | 'acp' | 'decisions' | 'runner';
	let activeTab = $state<TabId>('overview');

	let connecting = $state(true);
	let liveStatus = $state<DaemonStatusResponse | null>(null);
	let jobs = $state<DaemonJobSummary[]>([]);
	let clearingCache = $state(false);
	let unregistering = $state(false);
	let connectUrl = $state(data.link?.daemonUrl ?? 'http://127.0.0.1:4290');
	let connectToken = $state(data.link?.daemonToken ?? '');
	let unsubscribeSse: (() => void) | null = null;

	const daemonConnected = $derived(Boolean(liveStatus && data.link));

	async function connect() {
		connecting = true;
		liveStatus = null;
		unsubscribeSse?.();
		unsubscribeSse = null;

		if (!data.link) {
			connecting = false;
			return;
		}
		try {
			await checkDaemonHealth(data.link.daemonUrl, AbortSignal.timeout(1500));
			const status = await getDaemonStatus(
				data.link.daemonUrl,
				data.link.daemonToken,
				AbortSignal.timeout(2500)
			);
			liveStatus = status;
			const jobsRes = await listDaemonJobs(data.link.daemonUrl, data.link.daemonToken).catch(() => ({
				jobs: []
			}));
			jobs = jobsRes.jobs;

			unsubscribeSse = subscribeDaemonEvents(data.link.daemonUrl, data.link.daemonToken, {
				onJob: (job) => {
					const idx = jobs.findIndex((j) => j.id === job.id);
					if (idx >= 0) {
						jobs = jobs.map((j) => (j.id === job.id ? job : j));
					} else {
						jobs = [job, ...jobs];
					}
				}
			});
		} catch {
			liveStatus = null;
		} finally {
			connecting = false;
		}
	}

	async function refreshJobs() {
		if (!data.link || !daemonConnected) return;
		try {
			const res = await listDaemonJobs(data.link.daemonUrl, data.link.daemonToken);
			jobs = res.jobs;
		} catch (err) {
			toaster.error({
				title: 'Could not refresh jobs',
				description: err instanceof Error ? err.message : String(err)
			});
		}
	}

	async function handleCancelJob(jobId: string) {
		if (!data.link) return;
		try {
			const res = await cancelDaemonJob(data.link.daemonUrl, data.link.daemonToken, jobId);
			jobs = jobs.map((j) => (j.id === res.job.id ? res.job : j));
			toaster.info({ title: 'Job cancelled' });
		} catch (err) {
			toaster.error({
				title: 'Could not cancel job',
				description: err instanceof Error ? err.message : String(err)
			});
		}
	}

	async function handleClearAllCache() {
		if (
			!confirm(
				'Clear all cached audits, ACP sessions, transcripts, recommendations, demo recipes, and leases on both this daemon and the coordinator? Auth, style profiles, edit logs, activity logs, claims, and comments will be preserved.'
			)
		) {
			return;
		}
		clearingCache = true;
		try {
			if (data.link && daemonConnected) {
				await clearDaemonCache(data.link.daemonUrl, data.link.daemonToken, {});
			}
			const res = await submitEnhancedAction('?/clearAllCache', new FormData());
			if (res.type === 'failure') {
				toaster.error({
					title: 'Could not clear coordinator cache',
					description: String(res.data?.error ?? 'Unknown error')
				});
			} else {
				toaster.success({
					title: 'Cache cleared',
					description: 'Cleared audit and ACP caches.'
				});
			}
		} catch (err) {
			toaster.error({
				title: 'Could not clear cache',
				description: err instanceof Error ? err.message : String(err)
			});
		} finally {
			clearingCache = false;
		}
	}

	onMount(() => {
		void connect();
		return () => unsubscribeSse?.();
	});
</script>

<div class="space-y-6">
	<header class="space-y-3">
		<a
			href="/dashboard/daemons"
			class="text-surface-600-400 hover:text-surface-900-100 inline-flex items-center gap-1.5 text-xs font-medium"
		>
			<ArrowLeft class="h-3.5 w-3.5" />
			<span>Back to Daemons</span>
		</a>

		<div class="flex flex-wrap items-center justify-between gap-4">
			<div class="flex items-center gap-3">
				<div
					class="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg {daemonConnected
						? 'preset-tonal-success'
						: data.daemon.online
							? 'preset-tonal-primary'
							: 'preset-tonal-surface'}"
				>
					<Server class="h-5 w-5" />
				</div>
				<div class="space-y-0.5">
					<h1 class="font-mono text-xl font-bold tracking-tight">{data.daemon.daemonId}</h1>
					<div class="flex flex-wrap items-center gap-2 text-xs">
						<span
							class="badge {data.daemon.online
								? 'preset-tonal-success'
								: 'preset-tonal-surface'}"
						>
							{data.daemon.online ? 'Online' : 'Offline'}
						</span>
						<span class="text-surface-500 flex items-center gap-1">
							<Cpu class="h-3 w-3" />
							<span>{data.daemon.platform} · v{data.daemon.version}</span>
						</span>
						<span
							class="badge flex items-center gap-1 {data.daemon.sandboxMode !== 'host'
								? 'preset-tonal-success'
								: 'preset-tonal-warning'}"
						>
							{#if data.daemon.sandboxMode !== 'host'}
								<Shield class="h-3 w-3" />
							{:else}
								<ShieldAlert class="h-3 w-3" />
							{/if}
							<span>{data.daemon.sandboxMode}</span>
						</span>
					</div>
				</div>
			</div>

			{#if data.link}
				<button
					type="button"
					class="btn btn-sm preset-tonal-surface"
					onclick={() => void connect()}
					disabled={connecting}
				>
					<RefreshCw class="h-3.5 w-3.5 {connecting ? 'animate-spin' : ''}" />
					<span>Reconnect</span>
				</button>
			{/if}
		</div>
	</header>

	<div class="border-surface-200-800 flex flex-wrap gap-2 border-b pb-3">
		{#each [
			{ id: 'overview', label: 'Overview & Jobs' },
			{ id: 'ari', label: 'Ari & Programs' },
			{ id: 'acp', label: 'ACP Agent' },
			{ id: 'decisions', label: 'Decisions AI' },
			{ id: 'runner', label: 'Runner & Sandbox' }
		] as tab (tab.id)}
			<button
				type="button"
				class="btn btn-sm rounded-full {activeTab === tab.id
					? 'preset-filled-primary-500'
					: 'preset-tonal-surface'}"
				onclick={() => (activeTab = tab.id as TabId)}
			>
				{tab.label}
			</button>
		{/each}
	</div>

	{#if !data.link || (!connecting && !daemonConnected)}
		<StageCard
			title="Connect Local Daemon"
			description="Enter your local daemon URL and bearer token to manage live settings and jobs from this browser."
		>
			<form
				method="POST"
				action="?/connectLink"
				class="grid gap-3 sm:grid-cols-[14rem_1fr_auto] sm:items-end"
				use:enhance={() => {
					return async ({ result, update }) => {
						await update({ reset: false });
						if (result.type === 'success') {
							toaster.success({ title: 'Daemon link saved' });
							await invalidateAll();
							await connect();
						} else if (result.type === 'failure') {
							toaster.error({
								title: 'Could not save link',
								description: String(result.data?.error ?? 'Validation error')
							});
						}
					};
				}}
			>
				<label class="label space-y-1">
					<span class="label-text text-xs font-medium">Daemon URL</span>
					<input type="url" name="daemonUrl" class="input text-sm" bind:value={connectUrl} required />
				</label>
				<label class="label space-y-1">
					<span class="label-text text-xs font-medium">Bearer Token</span>
					<input
						type="password"
						name="daemonToken"
						class="input text-sm"
						placeholder="ash_dm_..."
						bind:value={connectToken}
						required
					/>
				</label>
				<button type="submit" class="btn preset-filled-primary-500">Save link</button>
			</form>
		</StageCard>
	{/if}

	{#if activeTab === 'overview'}
		<div class="space-y-6">
			{#if liveStatus}
				<div class="grid gap-4 sm:grid-cols-3">
					<div class="card preset-filled-surface-100-900 border-surface-200-800 space-y-1 border p-4">
						<div class="text-surface-500 text-xs font-medium">Coordinator</div>
						<div class="text-sm font-semibold">
							{liveStatus.coordinator.connected ? 'Connected' : 'Disconnected'}
						</div>
						<div class="text-surface-500 truncate text-xs">
							{liveStatus.coordinator.url ?? 'Not configured'}
						</div>
					</div>
					<div class="card preset-filled-surface-100-900 border-surface-200-800 space-y-1 border p-4">
						<div class="text-surface-500 text-xs font-medium">
							{liveStatus.backgroundTriage.mode === 'checks'
								? 'Background Static Checks'
								: 'Background Triage'}
						</div>
						<div class="text-sm font-semibold">
							{liveStatus.backgroundTriage.activeBackground} / {liveStatus.backgroundTriage.concurrency} active
						</div>
						<div class="text-surface-500 text-xs">
							{liveStatus.backgroundTriage.enrolledPrograms.length} enrolled program(s)
						</div>
					</div>
					<div class="card preset-filled-surface-100-900 border-surface-200-800 space-y-1 border p-4">
						<div class="text-surface-500 text-xs font-medium">ACP Provider</div>
						<div class="text-sm font-semibold capitalize">
							{liveStatus.resolved.acp?.provider ?? 'Not configured'}
						</div>
						<div class="text-surface-500 truncate text-xs">
							{liveStatus.resolved.acp?.model ?? '—'}
						</div>
					</div>
				</div>
			{/if}

			<div class="card preset-filled-surface-100-900 border-surface-200-800 border p-5">
				<ActiveJobsPanel
					{jobs}
					connected={daemonConnected}
					{connecting}
					programNames={data.programNames}
					onCancelJob={handleCancelJob}
					onRefresh={() => void refreshJobs()}
				/>
			</div>

			<StageCard
				title="Cache & Maintenance"
				description="Clear cached audits, ACP sessions, transcripts, and recommendations to force fresh triage runs. Auth, style profiles, edit logs, activity logs, claims, and comments are preserved."
			>
				<div class="flex flex-wrap items-center gap-3">
					<button
						type="button"
						class="btn preset-tonal-warning"
						disabled={clearingCache}
						onclick={() => void handleClearAllCache()}
					>
						{#if clearingCache}
							<LoaderCircle class="h-4 w-4 animate-spin" />
							<span>Clearing cache...</span>
						{:else}
							<Trash2 class="h-4 w-4" />
							<span>Clear all audit & ACP cache</span>
						{/if}
					</button>
				</div>
			</StageCard>

			<StageCard
				title="Danger Zone"
				description="Remove this daemon from the ASH directory and release its active leases. You can pair it again anytime."
			>
				<form
					method="POST"
					action="?/unregister"
					use:enhance={async ({ cancel }) => {
						if (!confirm(`Unregister daemon "${data.daemon.daemonId}"?`)) {
							cancel();
							return;
						}
						unregistering = true;
						if (data.link && daemonConnected) {
							await disconnectDaemonCoordinator(data.link.daemonUrl, data.link.daemonToken);
						}
						return async ({ result, update }) => {
							await update();
							unregistering = false;
							if (result.type === 'failure') {
								toaster.error({
									title: 'Could not unregister daemon',
									description: String(result.data?.error ?? 'Unknown error')
								});
							}
						};
					}}
				>
					<button type="submit" class="btn preset-tonal-error" disabled={unregistering}>
						{#if unregistering}
							<LoaderCircle class="h-4 w-4 animate-spin" />
							<span>Unregistering...</span>
						{:else}
							<Trash2 class="h-4 w-4" />
							<span>Unregister daemon</span>
						{/if}
					</button>
				</form>
			</StageCard>
		</div>
	{:else if !daemonConnected || !data.link}
		<p class="text-surface-500 text-sm">
			Connect your local daemon above to edit this section.
		</p>
	{:else if activeTab === 'ari'}
		<AriConfigForms
			daemonUrl={data.link.daemonUrl}
			daemonToken={data.link.daemonToken}
			verifyAction="?/noop"
			saveAction="?/saveProgramNames"
			submitLabel="Save Ari & Programs"
			showNextIcon={false}
			initialCookieConfigured={liveStatus?.secrets.ari.configured ?? false}
			initialAriBaseUrl={liveStatus?.resolved.ariBaseUrl ?? 'https://ari.hackclub.com'}
			initialEnrolledPrograms={liveStatus?.resolved.daemon.enrolledPrograms ?? data.daemon.programs}
			initialDefaultProgram={liveStatus?.config.defaultProgram ?? ''}
			initialConcurrency={liveStatus?.resolved.daemon.backgroundTriageConcurrency ?? 0}
			initialBackgroundMode={liveStatus?.resolved.daemon.backgroundMode ?? 'triage'}
		/>
	{:else if activeTab === 'acp'}
		<AcpConfigForms
			daemonUrl={data.link.daemonUrl}
			daemonToken={data.link.daemonToken}
			selectProviderAction="?/noop"
			saveAction="?/noop"
			submitLabel="Save ACP Settings"
			showNextIcon={false}
			initialProvider={liveStatus?.resolved.acp?.provider ?? ''}
			initialModel={liveStatus?.resolved.acp?.model ?? ''}
		/>
	{:else if activeTab === 'decisions'}
		<DecisionsConfigForms
			daemonUrl={data.link.daemonUrl}
			daemonToken={data.link.daemonToken}
			saveKeyAction="?/noop"
			saveAction="?/noop"
			submitLabel="Save Decisions Settings"
			showNextIcon={false}
			initialMode={liveStatus?.resolved.decisions?.provider ?? 'unset'}
			initialEndpoint={liveStatus?.resolved.decisions?.endpoint ?? ''}
			initialModel={liveStatus?.resolved.decisions?.model ?? ''}
		/>
	{:else if activeTab === 'runner'}
		<RunnerConfigForm
			daemonUrl={data.link.daemonUrl}
			daemonToken={data.link.daemonToken}
			saveAction="?/noop"
			showSubmitButton={false}
		/>
	{/if}
</div>
