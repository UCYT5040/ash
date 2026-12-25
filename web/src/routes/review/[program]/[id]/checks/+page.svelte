<script lang="ts">
	import LocalDaemonBanner from '#lib/components/queue/LocalDaemonBanner.svelte';
	import CheckResultList from '#lib/components/review/CheckResultList.svelte';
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
				title: 'Could not save feedback',
				description: String(res.data?.error ?? 'Save failed.')
			});
		}
	}
	async function clearAllProjectCache() {
		await review.clearProjectCache();
		await submitEnhancedAction(`${basePath}?/clearCache`, new FormData());
		await review.refreshProject();
		toaster.info({ title: 'Project cache cleared' });
	}

	async function freshRetriage() {
		await review.clearProjectCache();
		await submitEnhancedAction(`${basePath}?/clearCache`, new FormData());
		await review.runTriage({ fresh: true, noCache: true });
	}
</script>

<div class="space-y-6">
	<h1 class="text-2xl font-bold tracking-tight">Checks</h1>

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

	{#if review.projectError}
		<p class="text-error-500 text-sm">{review.projectError}</p>
	{/if}

	<CheckResultList
		project={review.project}
		audit={effectiveAudit}
		recommendation={effectiveRec}
		acpChecks={review.acpChecks}
		feedback={data.feedback}
		canRunActions={Boolean(review.daemon)}
		checksRunning={Boolean(review.activeCheckJob)}
		triageRunning={Boolean(review.activeTriageJob)}
		activeCheckJobId={review.activeCheckJob?.id ?? null}
		activeTriageJobId={review.activeTriageJob?.id ?? null}
		onRunChecks={() => void review.runChecks(true)}
		onRunTriage={() => void review.runTriage()}
		onFreshRetriage={() => void freshRetriage()}
		onClearCache={() => void clearAllProjectCache()}
		onCancelJob={(jobId) => void review.cancelJob(jobId)}
		acpHref="{basePath}/acp"
		onSaveFeedback={saveFeedback}
	/>
</div>
