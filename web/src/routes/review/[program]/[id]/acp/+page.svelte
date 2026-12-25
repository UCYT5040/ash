<script lang="ts">
	import { RotateCcw, Square } from '@lucide/svelte';
	import LocalDaemonBanner from '#lib/components/queue/LocalDaemonBanner.svelte';
	import AcpChatPane from '#lib/components/review/AcpChatPane.svelte';
	import FeedbackRetriagePanel from '#lib/components/review/FeedbackRetriagePanel.svelte';
	import type { AcpSessionWithEntries } from '#lib/daemon-client';
	import {
		buildFeedbackRetriagePrompt,
		summarizeFeedbackAndChanges,
		type ReviewFeedbackState
	} from '#lib/feedback';
	import { submitEnhancedAction } from '#lib/forms';
	import { getReviewContext } from '#lib/review-context.svelte';
	import { toaster } from '#lib/toaster';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const review = getReviewContext();

	const basePath = $derived(
		`/review/${encodeURIComponent(data.programSlug)}/${encodeURIComponent(data.projectId)}`
	);
	const effectiveAudit = $derived(review.localAudit ?? data.snapshot.latestAudit ?? null);
	const effectiveRec = $derived(
		review.localRecommendation ?? data.snapshot.latestRecommendation ?? null
	);

	// Merge local daemon sessions with coordinator sessions (preserving migrated history from other reviewers).
	const mergedSessions = $derived.by(() => {
		const map = new Map<string, AcpSessionWithEntries>();
		for (const s of data.snapshot.sessions ?? []) {
			map.set(s.sessionId, s);
		}
		for (const s of review.acpSessions) {
			const existing = map.get(s.sessionId);
			if (!existing || s.entries.length >= existing.entries.length) {
				map.set(s.sessionId, s);
			}
		}
		return [...map.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	});

	const summaryItems = $derived(
		summarizeFeedbackAndChanges({
			basePath,
			feedback: data.feedback,
			audit: effectiveAudit,
			acpChecks: review.acpChecks,
			recommendation: effectiveRec,
			humanReview: data.snapshot.latestHumanReview
		})
	);

	const busy = $derived(Boolean(review.activeTriageJob || review.activeChatJob));
	const isDeterministicWithoutAcp = $derived(
		effectiveRec?.source === 'deterministic' && mergedSessions.length === 0
	);

	async function saveFeedback(next: ReviewFeedbackState) {
		const fd = new FormData();
		fd.set('feedbackJson', JSON.stringify(next));
		await submitEnhancedAction(`${basePath}?/saveFeedback`, fd);
	}

	async function clearFeedback() {
		await submitEnhancedAction(`${basePath}?/clearFeedback`, new FormData());
		toaster.info({ title: 'Feedback cleared' });
	}

	async function sendFeedbackAndRetriage(overallComment: string): Promise<boolean> {
		const prompt = buildFeedbackRetriagePrompt({
			summaryItems,
			overallComment
		});
		const ok = await review.runTriage({
			...(prompt.trim() ? { feedbackPrompt: prompt } : {}),
			...(isDeterministicWithoutAcp ? { forceAcp: true } : {})
		});
		if (!ok) {
			return false;
		}
		if (overallComment.trim()) {
			await saveFeedback({ ...data.feedback, overallComment: '' });
		}
		return true;
	}
	async function freshRetriage() {
		await review.clearProjectCache();
		await submitEnhancedAction(`${basePath}?/clearCache`, new FormData());
		await review.runTriage({ fresh: true, noCache: true, forceAcp: true });
	}
</script>

<div class="flex h-[calc(100dvh-3rem)] flex-col gap-3 overflow-hidden lg:h-[calc(100dvh-5rem)]">
	<div class="shrink-0 space-y-2">
		<div class="flex flex-wrap items-center justify-between gap-2">
			<h1 class="text-xl font-bold tracking-tight">ACP</h1>
			<div class="flex flex-wrap items-center gap-2">
				{#if busy}
					{@const activeId = review.activeTriageJob?.id ?? review.activeChatJob?.id}
					{#if activeId}
						<button
							type="button"
							class="btn btn-sm preset-tonal-error"
							onclick={() => void review.cancelJob(activeId)}
						>
							<Square class="h-3.5 w-3.5" />
							<span>Cancel</span>
						</button>
					{/if}
				{:else if review.daemon}
					<button
						type="button"
						class="btn btn-sm preset-tonal-surface"
						onclick={() => void freshRetriage()}
						title="Clear cached audit/ACP session and start a fresh ACP triage"
					>
						<RotateCcw class="h-3.5 w-3.5" />
						<span>Fresh re-triage</span>
					</button>
				{/if}
			</div>
		</div>

		{#if isDeterministicWithoutAcp}
			<div
				class="card border-warning-500/30 bg-warning-500/10 flex flex-wrap items-center justify-between gap-2 border px-3.5 py-2 text-xs"
			>
				<span>
					<strong>ACP did not run.</strong> This submission received a deterministic rejection from
					failed blocking static checks. Add an optional comment below and run ACP if you think a
					blocking check was wrong or want a full review.
				</span>
			</div>
		{/if}

		{#if !review.daemon}
			<LocalDaemonBanner
				connectedDaemon={null}
				connecting={review.connecting}
				hasRegisteredDaemons={data.hasRegisteredDaemons}
				hasSavedLinks={data.daemonLinks.length > 0}
				connectAction="{basePath}?/connectDaemon"
				onRetry={() => void review.retryConnection(data.daemonLinks)}
				onRefresh={() => void review.refreshProject()}
				onConnected={() => void review.retryConnection(data.daemonLinks)}
			/>
		{/if}
	</div>

	<div class="min-h-0 flex-1">
		<AcpChatPane
			sessions={mergedSessions}
			reviewerNames={data.reviewerNames}
			configured={review.acpConfigured}
			sandboxBackend={review.sandboxBackend}
			availableCommands={review.acpAvailableCommands}
			probingCommands={review.probingCommands}
			canSend={Boolean(review.daemon)}
			{busy}
			skippedForDeterministic={isDeterministicWithoutAcp}
			streamingText={review.streamingText}
			streamingToolActivity={review.streamingToolActivity}
			streamingStatus={review.streamingStatus}
			onSendMessage={(msg, opts) => review.sendChatMessage(msg, opts)}
			onProbeCommands={() => void review.probeCommands(false)}
		/>
	</div>

	<div class="shrink-0">
		<FeedbackRetriagePanel
			{summaryItems}
			feedback={data.feedback}
			canSend={Boolean(review.daemon)}
			{busy}
			allowEmptyRun={isDeterministicWithoutAcp}
			buttonLabel={isDeterministicWithoutAcp ? 'Run ACP triage' : 'Send feedback & re-triage'}
			onSaveOverallComment={(comment) =>
				saveFeedback({ ...data.feedback, overallComment: comment })}
			onSendFeedbackRetriage={sendFeedbackAndRetriage}
			onClearFeedback={clearFeedback}
		/>
	</div>
</div>
