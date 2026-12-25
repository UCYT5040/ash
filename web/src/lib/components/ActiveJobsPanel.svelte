<script lang="ts">
	import {
		Ban,
		CheckCircle2,
		LoaderCircle,
		RefreshCw,
		Square,
		XCircle
	} from '@lucide/svelte';
	import type { DaemonJobSummary } from '#lib/daemon-client';

	interface Props {
		jobs: DaemonJobSummary[];
		connected: boolean;
		connecting?: boolean;
		programNames?: Record<string, string>;
		compact?: boolean;
		onCancelJob: (jobId: string) => Promise<void>;
		onRefresh?: () => void;
	}

	let {
		jobs,
		connected,
		connecting = false,
		programNames = {},
		compact = false,
		onCancelJob,
		onRefresh
	}: Props = $props();

	let cancellingIds = $state<Record<string, boolean>>({});

	const activeJobs = $derived(jobs.filter((j) => j.status === 'queued' || j.status === 'running'));
	const recentJobs = $derived(
		jobs
			.filter((j) => j.status !== 'queued' && j.status !== 'running')
			.slice(0, compact ? 4 : 8)
	);

	function formatElapsed(iso: string, endIso?: string | null): string {
		const start = Date.parse(iso);
		const end = endIso ? Date.parse(endIso) : Date.now();
		if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '0s';
		const sec = Math.floor((end - start) / 1000);
		if (sec < 60) return `${sec}s`;
		const min = Math.floor(sec / 60);
		const rem = sec % 60;
		return `${min}m ${rem}s`;
	}

	function jobHref(job: DaemonJobSummary): string | null {
		if (job.programSlug === '__learning__') return '/dashboard/learning';
		return `/review/${encodeURIComponent(job.programSlug)}/${encodeURIComponent(job.projectId)}/checks`;
	}

	function jobLabel(job: DaemonJobSummary): string {
		if (job.programSlug === '__learning__') {
			return job.projectId === 'edit-analysis' ? 'Edit analysis' : 'Style training';
		}
		const prog = programNames[job.programSlug] ?? job.programSlug;
		return `${prog} / ${job.projectId}`;
	}

	async function handleCancel(jobId: string) {
		cancellingIds = { ...cancellingIds, [jobId]: true };
		try {
			await onCancelJob(jobId);
		} finally {
			const next = { ...cancellingIds };
			delete next[jobId];
			cancellingIds = next;
		}
	}
</script>

<div class="space-y-4">
	<div class="flex flex-wrap items-center justify-between gap-2">
		<div class="flex items-center gap-2">
			<h3 class="text-sm font-semibold">Active Jobs</h3>
			{#if connected}
				<span
					class="badge text-xs {activeJobs.length > 0
						? 'preset-tonal-primary'
						: 'preset-tonal-surface'}"
				>
					{activeJobs.length} running
				</span>
			{/if}
		</div>
		{#if onRefresh && connected}
			<button
				type="button"
				class="btn btn-sm preset-tonal-surface h-7 px-2.5 text-xs"
				onclick={onRefresh}
			>
				<RefreshCw class="h-3.5 w-3.5" />
				<span>Refresh</span>
			</button>
		{/if}
	</div>

	{#if connecting}
		<div class="space-y-2">
			<div class="placeholder h-12 w-full animate-pulse rounded-lg"></div>
			<div class="placeholder h-12 w-full animate-pulse rounded-lg"></div>
		</div>
	{:else if !connected}
		<p class="text-surface-500 text-xs">
			Local daemon is not connected. Start <code>ash daemon</code> to view and cancel jobs.
		</p>
	{:else}
		{#if activeJobs.length === 0}
			<p class="text-surface-500 text-xs">No active jobs right now.</p>
		{:else}
			<div class="space-y-2">
				{#each activeJobs as job (job.id)}
					{@const href = jobHref(job)}
					{@const cancelling = Boolean(cancellingIds[job.id])}
					<div
						class="border-surface-200-800 bg-surface-50-950/60 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2.5 text-xs"
					>
						<div class="flex min-w-0 flex-1 items-center gap-2.5">
							<span class="bg-primary-500 h-2 w-2 shrink-0 animate-pulse rounded-full"></span>
							<span class="badge preset-tonal-primary shrink-0 text-[10px] capitalize">
								{job.kind}
							</span>
							{#if job.source === 'background'}
								<span class="badge preset-tonal-surface shrink-0 text-[10px]">bg</span>
							{/if}
							<div class="min-w-0 flex-1">
								{#if href}
									<a {href} class="hover:text-primary-400 truncate font-medium underline-offset-2 hover:underline">
										{jobLabel(job)}
									</a>
								{:else}
									<span class="truncate font-medium">{jobLabel(job)}</span>
								{/if}
								{#if job.summary}
									<p class="text-surface-500 truncate">{job.summary}</p>
								{/if}
							</div>
						</div>

						<div class="flex shrink-0 items-center gap-2">
							<span class="text-surface-500">{formatElapsed(job.startedAt)}</span>
							<button
								type="button"
								class="btn btn-sm preset-tonal-error h-7 px-2.5 text-xs"
								disabled={cancelling}
								onclick={() => void handleCancel(job.id)}
							>
								{#if cancelling}
									<LoaderCircle class="h-3 w-3 animate-spin" />
								{:else}
									<Square class="h-3 w-3" />
								{/if}
								<span>Cancel</span>
							</button>
						</div>
					</div>
				{/each}
			</div>
		{/if}

		{#if recentJobs.length > 0}
			<div class="border-surface-200-800 space-y-2 border-t pt-3">
				<div class="text-surface-500 text-[11px] font-semibold tracking-wider uppercase">
					Recent Jobs
				</div>
				<div class="space-y-1.5">
					{#each recentJobs as job (job.id)}
						{@const href = jobHref(job)}
						<div class="flex items-center justify-between gap-2 text-xs">
							<div class="flex min-w-0 flex-1 items-center gap-2">
								{#if job.status === 'completed'}
									<CheckCircle2 class="text-success-500 h-3.5 w-3.5 shrink-0" />
								{:else if job.status === 'cancelled'}
									<Ban class="text-surface-400 h-3.5 w-3.5 shrink-0" />
								{:else}
									<XCircle class="text-error-500 h-3.5 w-3.5 shrink-0" />
								{/if}
								<span class="badge preset-tonal-surface shrink-0 text-[10px] capitalize">
									{job.kind}
								</span>
								{#if href}
									<a {href} class="hover:text-primary-400 shrink-0 font-medium hover:underline">
										{job.projectId}
									</a>
								{:else}
									<span class="shrink-0 font-medium">{jobLabel(job)}</span>
								{/if}
								<span class="text-surface-500 truncate">
									{job.error ?? job.summary ?? job.status}
								</span>
							</div>
							<span class="text-surface-500 shrink-0 text-[11px]">
								{formatElapsed(job.startedAt, job.finishedAt)}
							</span>
						</div>
					{/each}
				</div>
			</div>
		{/if}
	{/if}
</div>
