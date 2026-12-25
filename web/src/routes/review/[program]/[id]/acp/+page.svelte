<script lang="ts">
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

	let probedProjectKey = $state('');
	$effect(() => {
		const key = `${data.programSlug}/${data.projectId}`;
		if (
			review.daemon &&
			review.acpConfigured &&
			review.acpAvailableCommands.length === 0 &&
			!review.loadingProject &&
			!busy &&
			probedProjectKey !== key
		) {
			probedProjectKey = key;
			void review.probeCommands(true);
		}
	});

	async function saveFeedback(next: ReviewFeedbackState) {
		const fd = new FormData();
		fd.set('feedbackJson', JSON.stringify(next));
		await submitEnhancedAction(`${basePath}?/saveFeedback`, fd);
	}

	async function clearFeedback() {
		await submitEnhancedAction(`${basePath}?/clearFeedback`, new FormData());
		toaster.info({ title: 'Feedback cleared' });
	}

	async function sendFeedbackAndRetriage(overallComment: string) {
		const nextFeedback: ReviewFeedbackState = {
			...data.feedback,
			overallComment
		};
		await saveFeedback(nextFeedback);

		const prompt = buildFeedbackRetriagePrompt({
			summaryItems,
			overallComment
		});
		if (!prompt.trim()) {
			await review.runTriage();
			return;
		}
		await review.runTriage({ feedbackPrompt: prompt });
	}
</script>

<div class="flex h-[calc(100dvh-3rem)] flex-col gap-3 overflow-hidden lg:h-[calc(100dvh-5rem)]">
	<div class="shrink-0 space-y-2">
		<h1 class="text-xl font-bold tracking-tight">ACP</h1>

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
			streamingText={review.streamingText}
			streamingToolActivity={review.streamingToolActivity}
			streamingStatus={review.streamingStatus}
			onSendMessage={(msg, opts) => void review.sendChatMessage(msg, opts)}
			onProbeCommands={() => void review.probeCommands(false)}
		/>
	</div>

	<div class="shrink-0">
		<FeedbackRetriagePanel
			{summaryItems}
			feedback={data.feedback}
			canSend={Boolean(review.daemon)}
			{busy}
			onSaveOverallComment={(comment) =>
				saveFeedback({ ...data.feedback, overallComment: comment })}
			onSendFeedbackRetriage={sendFeedbackAndRetriage}
			onClearFeedback={clearFeedback}
		/>
	</div>
</div>
