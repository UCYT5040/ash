<script lang="ts">
	import LocalDaemonBanner from '#lib/components/queue/LocalDaemonBanner.svelte';
	import DemoControlPanel from '#lib/components/review/DemoControlPanel.svelte';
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
	const effectiveRecipe = $derived(
		review.localDemoRecipe ?? data.snapshot.latestAudit?.demoRecipe ?? null
	);
	const effectiveAudit = $derived(review.localAudit ?? data.snapshot.latestAudit ?? null);
	const effectiveRec = $derived(
		review.localRecommendation ?? data.snapshot.latestRecommendation ?? null
	);

	async function saveFeedback(next: ReviewFeedbackState) {
		const fd = new FormData();
		fd.set('feedbackJson', JSON.stringify(next));
		const res = await submitEnhancedAction(`${basePath}?/saveFeedback`, fd);
		if (res.type === 'failure') {
			toaster.error({
				title: 'Could not save demo feedback',
				description: String(res.data?.error ?? 'Save failed.')
			});
		} else {
			toaster.success({ title: 'Demo feedback saved' });
		}
	}

	async function sendFeedbackToAcp(next: ReviewFeedbackState): Promise<boolean> {
		const fd = new FormData();
		fd.set('feedbackJson', JSON.stringify(next));
		const res = await submitEnhancedAction(`${basePath}?/saveFeedback`, fd);
		if (res.type === 'failure') {
			toaster.error({
				title: 'Could not save demo feedback',
				description: String(res.data?.error ?? 'Save failed.')
			});
			return false;
		}

		const summaryItems = summarizeFeedbackAndChanges({
			basePath,
			feedback: next,
			audit: effectiveAudit,
			acpChecks: review.acpChecks,
			recommendation: effectiveRec,
			humanReview: data.snapshot.latestHumanReview
		});
		const prompt = buildFeedbackRetriagePrompt({
			summaryItems,
			overallComment: next.overallComment
		});
		const isDeterministicWithoutAcp =
			effectiveRec?.source === 'deterministic' &&
			review.acpSessions.length === 0 &&
			(data.snapshot.sessions?.length ?? 0) === 0;

		return await review.runTriage({
			...(prompt.trim() ? { feedbackPrompt: prompt } : {}),
			...(isDeterministicWithoutAcp ? { forceAcp: true } : {})
		});
	}
</script>

<div class="space-y-6">
	<h1 class="text-2xl font-bold tracking-tight">Demo</h1>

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

	<DemoControlPanel
		demoState={review.demoState}
		demoNote={review.demoNote}
		recipe={effectiveRecipe}
		feedback={data.feedback}
		canControl={Boolean(review.daemon)}
		busy={review.demoBusy}
		triageRunning={Boolean(review.activeTriageJob)}
		onLaunch={(overrides) => void review.launchDemo(overrides)}
		onStop={() => void review.stopDemo()}
		onSaveFeedback={saveFeedback}
		onSendFeedbackToAcp={sendFeedbackToAcp}
	/>
</div>
