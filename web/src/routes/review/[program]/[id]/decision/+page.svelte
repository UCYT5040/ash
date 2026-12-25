<script lang="ts">
	import DecisionForm from '#lib/components/review/DecisionForm.svelte';
	import { getReviewContext } from '#lib/review-context.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const review = getReviewContext();

	const effectiveRec = $derived(
		review.localRecommendation ?? data.snapshot.latestRecommendation ?? null
	);
</script>

<div class="space-y-6">
	<h1 class="text-2xl font-bold tracking-tight">Decision</h1>

	<DecisionForm
		project={review.project}
		recommendation={effectiveRec}
		humanReview={data.snapshot.latestHumanReview}
		ariUrl={review.ariUrl}
		daemonConnected={Boolean(review.daemon)}
		onSendToAri={(draft) => review.saveDraftToAri(draft)}
	/>
</div>
