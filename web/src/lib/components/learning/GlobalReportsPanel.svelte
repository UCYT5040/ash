<script lang="ts">
	import type { GlobalCheckReport } from '@ash/shared';
	import { ArrowUpRight, CheckCircle2, RotateCcw, XCircle } from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import { toaster } from '#lib/toaster';

	interface Props {
		reports: GlobalCheckReport[];
		reviewerNames: Record<string, string>;
	}

	let { reports, reviewerNames }: Props = $props();

	let statusFilter = $state<'open' | 'resolved' | 'dismissed' | 'all'>('open');
	let noteDrafts = $state<Record<string, string>>({});

	const counts = $derived.by(() => {
		const c = { open: 0, resolved: 0, dismissed: 0, all: reports.length };
		for (const r of reports) {
			c[r.status] += 1;
		}
		return c;
	});

	const visible = $derived(
		statusFilter === 'all' ? reports : reports.filter((r) => r.status === statusFilter)
	);

	const categoryLabel: Record<GlobalCheckReport['category'], string> = {
		missing_check: 'Missing check',
		false_positive: 'False positive',
		false_negative: 'False negative',
		check_improvement: 'Improvement'
	};

	const triggerLabel: Record<GlobalCheckReport['trigger'], string> = {
		acp_observation: 'ACP observation',
		human_feedback: 'Human feedback'
	};

	function nameFor(id: string | null | undefined): string {
		if (!id) return 'Unknown';
		return reviewerNames[id] ?? id;
	}
</script>

<StageCard
	title="Global Static-Check Reports"
	description="Shared across all reviewers on this ASH instance. ACP agents log repeatable gaps here so checks can be improved over time."
>
	<div class="flex flex-wrap items-center gap-1.5">
		<button
			type="button"
			class="btn btn-sm rounded-full {statusFilter === 'open'
				? 'preset-filled-primary-500'
				: 'preset-tonal-surface'}"
			onclick={() => (statusFilter = 'open')}
		>
			Open ({counts.open})
		</button>
		<button
			type="button"
			class="btn btn-sm rounded-full {statusFilter === 'resolved'
				? 'preset-filled-primary-500'
				: 'preset-tonal-surface'}"
			onclick={() => (statusFilter = 'resolved')}
		>
			Resolved ({counts.resolved})
		</button>
		<button
			type="button"
			class="btn btn-sm rounded-full {statusFilter === 'dismissed'
				? 'preset-filled-primary-500'
				: 'preset-tonal-surface'}"
			onclick={() => (statusFilter = 'dismissed')}
		>
			Dismissed ({counts.dismissed})
		</button>
		<button
			type="button"
			class="btn btn-sm rounded-full {statusFilter === 'all'
				? 'preset-filled-primary-500'
				: 'preset-tonal-surface'}"
			onclick={() => (statusFilter = 'all')}
		>
			All ({counts.all})
		</button>
	</div>

	{#if visible.length === 0}
		<p class="text-surface-500 py-4 text-center text-sm">
			No {statusFilter === 'all' ? '' : `${statusFilter} `}reports yet.
		</p>
	{:else}
		<div class="space-y-3">
			{#each visible as report (report.reportId)}
				<div class="border-surface-200-800 space-y-3 rounded-lg border p-4 text-xs">
					<div class="flex flex-wrap items-start justify-between gap-2">
						<div class="min-w-0 space-y-1">
							<div class="flex flex-wrap items-center gap-2">
								<span class="text-sm font-semibold">{report.title}</span>
								<span class="badge preset-tonal-surface text-[10px]">
									{categoryLabel[report.category]}
								</span>
								<span class="badge preset-tonal-surface text-[10px]">
									{triggerLabel[report.trigger]}
								</span>
								{#if report.suggestedCheckId}
									<span class="badge preset-outlined-surface-200-800 font-mono text-[10px]">
										{report.suggestedCheckId}
									</span>
								{/if}
								<span
									class="badge text-[10px] capitalize {report.status === 'resolved'
										? 'preset-tonal-success'
										: report.status === 'dismissed'
											? 'preset-tonal-surface'
											: 'preset-tonal-warning'}"
								>
									{report.status}
								</span>
							</div>
							<div class="text-surface-500 flex flex-wrap items-center gap-2 text-[11px]">
								<span>Reported by {nameFor(report.reportedByReviewerId)}</span>
								<span>·</span>
								<span>{new Date(report.createdAt).toLocaleString()}</span>
								<span>·</span>
								<a
									href="/review/{encodeURIComponent(report.programSlug)}/{encodeURIComponent(report.projectId)}/checks"
									class="text-primary-500 inline-flex items-center gap-0.5 hover:underline"
								>
									<span>{report.programSlug}/{report.projectId}</span>
									<ArrowUpRight class="h-3 w-3" />
								</a>
							</div>
						</div>
					</div>

					<p class="text-surface-700-300 whitespace-pre-wrap leading-relaxed">
						{report.description}
					</p>

					{#if report.evidence}
						<pre class="bg-surface-950 text-surface-100 overflow-x-auto rounded-md p-2.5 font-mono text-[11px] whitespace-pre-wrap">{report.evidence}</pre>
					{/if}

					{#if report.status !== 'open' && (report.resolutionNote || report.resolvedByReviewerId)}
						<div class="bg-surface-200-800/40 rounded-md p-2.5 text-[11px]">
							<span class="font-medium capitalize">{report.status}</span>
							by {nameFor(report.resolvedByReviewerId)}
							{#if report.resolvedAt}
								on {new Date(report.resolvedAt).toLocaleString()}
							{/if}
							{#if report.resolutionNote}
								— {report.resolutionNote}
							{/if}
						</div>
					{/if}

					<form
						method="POST"
						action="?/updateGlobalReport"
						class="border-surface-200-800 flex flex-col gap-2 border-t pt-3 sm:flex-row sm:items-center"
						use:enhance={() => {
							return async ({ result, update }) => {
								await update({ reset: false });
								if (result.type === 'success') {
									noteDrafts = { ...noteDrafts, [report.reportId]: '' };
									toaster.success({ title: 'Report updated' });
								} else if (result.type === 'failure') {
									toaster.error({
										title: 'Could not update report',
										description: String(result.data?.error ?? 'Update failed.')
									});
								}
							};
						}}
					>
						<input type="hidden" name="reportId" value={report.reportId} />
						{#if report.status === 'open'}
							<input
								type="text"
								name="resolutionNote"
								class="input flex-1 text-xs"
								placeholder="Optional note when resolving or dismissing…"
								value={noteDrafts[report.reportId] ?? ''}
								oninput={(e) => {
									noteDrafts = {
										...noteDrafts,
										[report.reportId]: (e.currentTarget as HTMLInputElement).value
									};
								}}
							/>
							<div class="flex shrink-0 gap-2">
								<button
									type="submit"
									name="status"
									value="resolved"
									class="btn btn-sm preset-tonal-success"
								>
									<CheckCircle2 class="h-3.5 w-3.5" />
									<span>Resolve</span>
								</button>
								<button
									type="submit"
									name="status"
									value="dismissed"
									class="btn btn-sm preset-tonal-surface"
								>
									<XCircle class="h-3.5 w-3.5" />
									<span>Dismiss</span>
								</button>
							</div>
						{:else}
							<div class="flex flex-1 justify-end">
								<button
									type="submit"
									name="status"
									value="open"
									class="btn btn-sm preset-tonal-surface"
								>
									<RotateCcw class="h-3.5 w-3.5" />
									<span>Reopen</span>
								</button>
							</div>
						{/if}
					</form>
				</div>
			{/each}
		</div>
	{/if}
</StageCard>
