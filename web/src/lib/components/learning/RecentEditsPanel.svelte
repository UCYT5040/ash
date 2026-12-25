<script lang="ts">
	import type { ReviewEditLog } from '@ash/shared';
	import {
		ArrowUpRight,
		ChevronDown,
		ChevronUp,
		LoaderCircle,
		Sparkles
	} from '@lucide/svelte';
	import { onDestroy, onMount } from 'svelte';
	import { invalidateAll } from '$app/navigation';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import LocalDaemonBanner from '#lib/components/queue/LocalDaemonBanner.svelte';
	import {
		checkDaemonHealth,
		getDaemonStatus,
		startAnalyzeEditsJob,
		subscribeDaemonEvents,
		type DaemonJobSummary
	} from '#lib/daemon-client';
	import type { ReviewerEditStats } from '#lib/server/activity';
	import type { UserDaemonLink } from '#lib/server/onboarding';
	import { toaster } from '#lib/toaster';

	interface Props {
		edits: ReviewEditLog[];
		editStats: ReviewerEditStats;
		daemonLinks: UserDaemonLink[];
		hasRegisteredDaemons: boolean;
	}

	let { edits, editStats, daemonLinks, hasRegisteredDaemons }: Props = $props();

	let daemon = $state<{ daemonId: string; daemonUrl: string; daemonToken: string } | null>(null);
	let connecting = $state(true);
	let acpConfigured = $state<{ provider: string; model: string } | null>(null);
	let unsubscribeSse: (() => void) | null = null;

	let includeAnalyzed = $state(false);
	let expanded = $state<Record<string, boolean>>({});
	let activeJob = $state<DaemonJobSummary | null>(null);
	let statusText = $state<string | null>(null);
	let starting = $state(false);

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
				acpConfigured = status.resolved.acp;
				break;
			} catch {
				// try next link
			}
		}

		daemon = found;
		connecting = false;
		if (!found) return;

		unsubscribeSse = subscribeDaemonEvents(found.daemonUrl, found.daemonToken, {
			onJob: (job) => {
				if (job.kind !== 'learn' || job.projectId !== 'edit-analysis') return;
				const running = job.status === 'queued' || job.status === 'running';
				activeJob = running ? job : null;
				if (job.summary) statusText = job.summary;
				if (!running) {
					if (job.status === 'completed') {
						toaster.success({
							title: 'Style refined from recent edits',
							description: job.summary ?? 'Your style profile has been updated.'
						});
						void invalidateAll();
					} else if (job.status === 'failed') {
						toaster.error({
							title: 'Edit analysis failed',
							description: job.error ?? 'Check your daemon logs.'
						});
					}
				}
			},
			onAcp: (ev) => {
				if (ev.programSlug === '__learning__' && ev.projectId === 'edit-analysis' && ev.kind === 'status') {
					statusText = ev.text;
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

	function toggle(id: string) {
		expanded = { ...expanded, [id]: !expanded[id] };
	}

	function formatFieldValue(edit: ReviewEditLog, field: string, side: 'before' | 'after'): string {
		const snap = edit[side];
		if (field === 'deflateSeconds') {
			return snap.deflateSeconds === null ? '(none)' : `${Math.round((snap.deflateSeconds / 3600) * 100) / 100}h`;
		}
		const val = String(snap[field as keyof typeof snap] ?? '');
		return val.trim() ? val : '(empty)';
	}

	const fieldLabel: Record<string, string> = {
		decision: 'Decision',
		note: 'Maker note',
		audit: 'Justification',
		technicalFeatures: 'Tech features',
		deflateSeconds: 'Deflation hours',
		deflationReason: 'Deflation reason'
	};

	const topFields = $derived(
		Object.entries(editStats.fieldEditCounts)
			.sort((a, b) => b[1] - a[1])
			.slice(0, 4)
	);

	const running = $derived(starting || Boolean(activeJob));
	const eligibleCount = $derived(
		includeAnalyzed ? editStats.totalGroupedEdits : editStats.unanalyzedEdits
	);

	async function handleAnalyze() {
		if (!daemon || running || eligibleCount === 0) return;
		starting = true;
		statusText = 'Starting edit analysis…';
		try {
			const res = await startAnalyzeEditsJob(daemon.daemonUrl, daemon.daemonToken, {
				limit: 20,
				includeAnalyzed
			});
			activeJob = res.job;
		} catch (err) {
			statusText = null;
			toaster.error({
				title: 'Could not analyze recent edits',
				description: err instanceof Error ? err.message : String(err)
			});
		} finally {
			starting = false;
		}
	}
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

	<StageCard
		title="Edit Stats & AI Refinement"
		description="Repeated saves on the same review draft are grouped automatically within 15 minutes so diffs stay readable."
	>
		<div class="flex flex-wrap items-center gap-2 text-xs">
			<span class="badge preset-tonal-surface">{editStats.totalGroupedEdits} grouped edits</span>
			<span class="badge {editStats.unanalyzedEdits > 0 ? 'preset-tonal-primary' : 'preset-tonal-surface'}">
				{editStats.unanalyzedEdits} unanalyzed
			</span>
			<span class="badge preset-tonal-surface">{editStats.totalIndividualSaves} total saves</span>
			{#each topFields as [field, count] (field)}
				<span class="badge preset-outlined-surface-200-800">
					{fieldLabel[field] ?? field}: {count}
				</span>
			{/each}
		</div>

		<div class="flex flex-wrap items-center justify-between gap-3 pt-1">
			{#if connecting}
				<div class="flex flex-col gap-1.5">
					<div class="placeholder h-4 w-48 animate-pulse"></div>
					<div class="placeholder h-3.5 w-64 animate-pulse"></div>
				</div>
				<div class="placeholder h-10 w-56 animate-pulse rounded-md"></div>
			{:else}
				<div class="flex flex-col gap-1">
					<label class="flex cursor-pointer items-center gap-2 text-xs">
						<input type="checkbox" class="checkbox" bind:checked={includeAnalyzed} />
						<span>Include already-analyzed edits</span>
					</label>
					{#if statusText}
						<p class="text-surface-500 text-xs">{statusText}</p>
					{:else if daemon && !acpConfigured}
						<p class="text-warning-500 text-xs">
							Configure an ACP provider & model on your daemon to refine your style.
						</p>
					{/if}
				</div>

				<button
					type="button"
					class="btn preset-filled-primary-500"
					disabled={!daemon || !acpConfigured || running || eligibleCount === 0}
					onclick={() => void handleAnalyze()}
				>
					{#if running}
						<LoaderCircle class="h-4 w-4 animate-spin" />
						<span>Analyzing…</span>
					{:else}
						<Sparkles class="h-4 w-4" />
						<span>Analyze Edits & Update Style</span>
					{/if}
				</button>
			{/if}
		</div>
	</StageCard>

	<StageCard
		title="Recent Grouped Edits"
		description="Inspect before and after snapshots of your edits to AI-drafted reviews."
	>
		{#if edits.length === 0}
			<p class="text-surface-500 text-sm">
				No edited drafts logged yet. Whenever you edit a decision draft in a review, the diff will
				be recorded here automatically.
			</p>
		{:else}
			<div class="space-y-2.5">
				{#each edits as edit (edit.editId)}
					{@const isOpen = Boolean(expanded[edit.editId])}
					<div class="border-surface-200-800 rounded-lg border text-xs">
						<div class="flex flex-wrap items-center justify-between gap-2 p-3">
							<div class="flex min-w-0 flex-wrap items-center gap-2">
								<a
									href="/review/{encodeURIComponent(edit.programSlug)}/{encodeURIComponent(edit.projectId)}/decision"
									class="inline-flex items-center gap-1 font-semibold hover:underline"
								>
									<span>{edit.projectTitle || `${edit.programSlug}/${edit.projectId}`}</span>
									<ArrowUpRight class="h-3.5 w-3.5" />
								</a>
								<span class="badge preset-tonal-surface text-[10px]">
									{edit.editCount} save{edit.editCount === 1 ? '' : 's'} grouped
								</span>
								<span class="badge preset-tonal-surface text-[10px] capitalize">
									from {edit.baselineSource}
								</span>
								<span
									class="badge text-[10px] {edit.analyzedAt
										? 'preset-tonal-success'
										: 'preset-tonal-warning'}"
								>
									{edit.analyzedAt ? 'Analyzed' : 'New'}
								</span>
							</div>

							<div class="flex items-center gap-2">
								<span class="text-surface-500 text-[11px]">
									{new Date(edit.lastEditedAt).toLocaleString()}
								</span>
								<button
									type="button"
									class="text-surface-500 hover:text-surface-900-100 p-1"
									onclick={() => toggle(edit.editId)}
									aria-label={isOpen ? 'Collapse diff' : 'Expand diff'}
								>
									{#if isOpen}
										<ChevronUp class="h-4 w-4" />
									{:else}
										<ChevronDown class="h-4 w-4" />
									{/if}
								</button>
							</div>
						</div>

						<div class="flex flex-wrap gap-1.5 px-3 pb-3">
							{#each edit.changedFields as field (field)}
								<span class="badge preset-outlined-surface-200-800 text-[10px]">
									{fieldLabel[field] ?? field}
								</span>
							{/each}
						</div>

						{#if isOpen}
							<div class="border-surface-200-800 space-y-3 border-t p-3">
								{#each edit.changedFields as field (field)}
									<div class="space-y-1.5">
										<div class="font-medium">{fieldLabel[field] ?? field}</div>
										<div class="grid gap-2 sm:grid-cols-2">
											<div class="bg-error-500/10 border-error-500/20 rounded-md border p-2">
												<div class="text-error-400 mb-1 text-[10px] font-medium uppercase">Before</div>
												<p class="whitespace-pre-wrap break-words leading-relaxed">
													{formatFieldValue(edit, field, 'before')}
												</p>
											</div>
											<div class="bg-success-500/10 border-success-500/20 rounded-md border p-2">
												<div class="text-success-400 mb-1 text-[10px] font-medium uppercase">After</div>
												<p class="whitespace-pre-wrap break-words leading-relaxed">
													{formatFieldValue(edit, field, 'after')}
												</p>
											</div>
										</div>
									</div>
								{/each}
							</div>
						{/if}
					</div>
				{/each}
			</div>
		{/if}
	</StageCard>
</div>
