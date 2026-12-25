<script lang="ts">
	import LocalDaemonBanner from '#lib/components/queue/LocalDaemonBanner.svelte';
	import DemoControlPanel from '#lib/components/review/DemoControlPanel.svelte';
	import type { ReviewFeedbackState } from '#lib/feedback';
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
		onLaunch={(overrides) => void review.launchDemo(overrides)}
		onStop={() => void review.stopDemo()}
		onSaveFeedback={saveFeedback}
	/>
</div>
