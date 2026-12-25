<script lang="ts">
	import { onMount } from 'svelte';
	import {
		Activity,
		Bot,
		CheckSquare,
		GraduationCap,
		Inbox,
		Server
	} from '@lucide/svelte';
	import ActiveJobsPanel from '#lib/components/ActiveJobsPanel.svelte';
	import {
		cancelDaemonJob,
		checkDaemonHealth,
		listDaemonJobs,
		subscribeDaemonEvents,
		type DaemonJobSummary
	} from '#lib/daemon-client';
	import { toaster } from '#lib/toaster';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	let connecting = $state(true);
	let connectedDaemon = $state<{ url: string; token: string } | null>(null);
	let jobs = $state<DaemonJobSummary[]>([]);
	let unsubscribeSse: (() => void) | null = null;

	function formatRelative(iso: string): string {
		const ms = Date.now() - Date.parse(iso);
		if (!Number.isFinite(ms) || ms < 0) return 'just now';
		const seconds = Math.floor(ms / 1000);
		if (seconds < 60) return `${seconds}s ago`;
		const minutes = Math.floor(seconds / 60);
		if (minutes < 60) return `${minutes}m ago`;
		const hours = Math.floor(minutes / 60);
		if (hours < 24) return `${hours}h ago`;
		return `${Math.floor(hours / 24)}d ago`;
	}

	function formatDetails(details: Record<string, unknown> | null): string {
		if (!details) return '';
		const parts: string[] = [];
		if (typeof details.decision === 'string') parts.push(`decision: ${details.decision}`);
		if (typeof details.status === 'string') parts.push(`status: ${details.status}`);
		if (Array.isArray(details.changedFields) && details.changedFields.length > 0) {
			parts.push(`fields: ${details.changedFields.join(', ')}`);
		}
		if (typeof details.editCount === 'number' && details.editCount > 1) {
			parts.push(`${details.editCount} saves`);
		}
		if (typeof details.title === 'string') parts.push(details.title);
		if (typeof details.count === 'number') parts.push(`count: ${details.count}`);
		return parts.join(' · ');
	}

	function actionTone(action: string): string {
		if (action === 'draft.sent_to_ari' || action === 'review.marked_submitted') {
			return 'preset-tonal-success';
		}
		if (action === 'draft.saved' || action === 'draft.edited') return 'preset-tonal-primary';
		if (action === 'cache.cleared' || action === 'daemon.unregistered') return 'preset-tonal-warning';
		return 'preset-tonal-surface';
	}

	async function connect() {
		connecting = true;
		unsubscribeSse?.();
		unsubscribeSse = null;
		let found: { url: string; token: string } | null = null;
		for (const link of data.daemonLinks) {
			try {
				await checkDaemonHealth(link.daemonUrl, AbortSignal.timeout(1500));
				found = { url: link.daemonUrl, token: link.daemonToken };
				break;
			} catch {
				// Try next daemon link.
			}
		}
		connectedDaemon = found;
		if (found) {
			try {
				const res = await listDaemonJobs(found.url, found.token);
				jobs = res.jobs;
			} catch {
				jobs = [];
			}
			unsubscribeSse = subscribeDaemonEvents(found.url, found.token, {
				onJob: (job) => {
					const idx = jobs.findIndex((j) => j.id === job.id);
					if (idx >= 0) {
						jobs = jobs.map((j) => (j.id === job.id ? job : j));
					} else {
						jobs = [job, ...jobs];
					}
				}
			});
		}
		connecting = false;
	}

	async function refreshJobs() {
		if (!connectedDaemon) return;
		try {
			const res = await listDaemonJobs(connectedDaemon.url, connectedDaemon.token);
			jobs = res.jobs;
		} catch (err) {
			toaster.error({
				title: 'Could not refresh jobs',
				description: err instanceof Error ? err.message : String(err)
			});
		}
	}

	async function handleCancelJob(jobId: string) {
		if (!connectedDaemon) return;
		try {
			const res = await cancelDaemonJob(connectedDaemon.url, connectedDaemon.token, jobId);
			jobs = jobs.map((j) => (j.id === res.job.id ? res.job : j));
			toaster.info({ title: 'Job cancelled' });
		} catch (err) {
			toaster.error({
				title: 'Could not cancel job',
				description: err instanceof Error ? err.message : String(err)
			});
		}
	}

	onMount(() => {
		void connect();
		return () => unsubscribeSse?.();
	});
</script>

<div class="space-y-6">
	<header class="flex flex-wrap items-center justify-between gap-4">
		<div class="space-y-1">
			<h1 class="text-2xl font-bold tracking-tight">Home</h1>
			<p class="text-surface-600-400 text-sm">
				Review progress, live daemon jobs, and recent audit activity.
			</p>
		</div>
		<div class="flex flex-wrap gap-2">
			<a href="/dashboard/queue" class="btn btn-sm preset-filled-primary-500">
				<Inbox class="h-4 w-4" />
				<span>Queue</span>
			</a>
			<a href="/dashboard/daemons" class="btn btn-sm preset-tonal-surface">
				<Server class="h-4 w-4" />
				<span>Daemons</span>
			</a>
			<a href="/dashboard/learning" class="btn btn-sm preset-tonal-surface">
				<GraduationCap class="h-4 w-4" />
				<span>Learning</span>
			</a>
		</div>
	</header>

	<section class="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
		<div class="card preset-filled-surface-100-900 border-surface-200-800 space-y-2 border p-4">
			<div class="text-surface-500 flex items-center justify-between text-xs font-medium">
				<span>Triaged Projects</span>
				<Bot class="h-4 w-4" />
			</div>
			<div class="text-2xl font-bold">{data.triaged.totalProjects}</div>
			<p class="text-surface-500 text-xs">
				{data.triaged.approved} approve · {data.triaged.changes} changes · {data.triaged.rejected} reject
			</p>
			<p class="text-surface-500 text-[11px]">
				{data.triaged.acp} ACP · {data.triaged.deterministic} deterministic
			</p>
		</div>

		<div class="card preset-filled-surface-100-900 border-surface-200-800 space-y-2 border p-4">
			<div class="text-surface-500 flex items-center justify-between text-xs font-medium">
				<span>Your Reviews</span>
				<CheckSquare class="h-4 w-4" />
			</div>
			<div class="text-2xl font-bold">{data.myReviews.total}</div>
			<p class="text-surface-500 text-xs">
				{data.myReviews.accepted} accepted · {data.myReviews.edited} edited · {data.myReviews.overridden} overridden
			</p>
			<p class="text-surface-500 text-[11px]">
				{data.myReviews.sentToAriByMe} sent to Ari by you ({data.myReviews.sentToAriTotal} total)
			</p>
		</div>

		<div class="card preset-filled-surface-100-900 border-surface-200-800 space-y-2 border p-4">
			<div class="text-surface-500 flex items-center justify-between text-xs font-medium">
				<span>Daemons & Claims</span>
				<Server class="h-4 w-4" />
			</div>
			<div class="text-2xl font-bold">{data.daemons.online} / {data.daemons.total}</div>
			<p class="text-surface-500 text-xs">
				Online team daemons ({data.daemons.mineOnline}/{data.daemons.mineTotal} yours)
			</p>
			<p class="text-surface-500 text-[11px]">
				{data.daemons.activeClaimsMine} claim(s) by you ({data.daemons.activeClaimsTotal} total)
			</p>
		</div>

		<div class="card preset-filled-surface-100-900 border-surface-200-800 space-y-2 border p-4">
			<div class="text-surface-500 flex items-center justify-between text-xs font-medium">
				<span>Learning & Gaps</span>
				<GraduationCap class="h-4 w-4" />
			</div>
			<div class="text-2xl font-bold">{data.learning.editStats.totalGroupedEdits}</div>
			<p class="text-surface-500 text-xs">
				Grouped edit(s) ({data.learning.editStats.unanalyzedEdits} unanalyzed)
			</p>
			<p class="text-surface-500 text-[11px]">
				{data.learning.openGlobalReports} open static-check report(s)
			</p>
		</div>
	</section>

	<section class="card preset-filled-surface-100-900 border-surface-200-800 border p-5">
		<ActiveJobsPanel
			{jobs}
			connected={Boolean(connectedDaemon)}
			{connecting}
			programNames={data.programNames}
			onCancelJob={handleCancelJob}
			onRefresh={() => void refreshJobs()}
		/>
	</section>

	<section class="card preset-filled-surface-100-900 border-surface-200-800 space-y-4 border p-5">
		<div class="flex items-center justify-between gap-2">
			<div class="flex items-center gap-2">
				<Activity class="h-4 w-4" />
				<h2 class="text-sm font-semibold">Recent Audit & Activity Log</h2>
			</div>
			<span class="badge preset-tonal-surface text-xs">{data.recentActivity.length}</span>
		</div>

		{#if data.recentActivity.length === 0}
			<p class="text-surface-500 text-xs">
				No activity logged yet. Claims, saved drafts, edits, Ari draft sends, cache clears, and
				comments will appear here automatically.
			</p>
		{:else}
			<div class="divide-surface-200-800 divide-y">
				{#each data.recentActivity as item (item.logId)}
					{@const detailText = formatDetails(item.details)}
					<div class="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs">
						<div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
							<span class="badge text-[10px] {actionTone(item.action)}">{item.action}</span>
							<span class="font-medium">{item.reviewerName}</span>
							{#if item.programSlug && item.projectId}
								<a
									href="/review/{encodeURIComponent(item.programSlug)}/{encodeURIComponent(item.projectId)}/checks"
									class="text-primary-400 hover:underline"
								>
									{item.projectId}
								</a>
							{/if}
							{#if detailText}
								<span class="text-surface-500 truncate">{detailText}</span>
							{/if}
						</div>
						<span class="text-surface-500 shrink-0 text-[11px]">
							{formatRelative(item.createdAt)}
						</span>
					</div>
				{/each}
			</div>
		{/if}
	</section>
</div>
