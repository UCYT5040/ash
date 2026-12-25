<script lang="ts">
	import ReviewerCommentsPanel from '#lib/components/review/ReviewerCommentsPanel.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const basePath = $derived(
		`/review/${encodeURIComponent(data.programSlug)}/${encodeURIComponent(data.projectId)}`
	);
</script>

<div class="space-y-6">
	<h1 class="text-2xl font-bold tracking-tight">Comments</h1>

	<ReviewerCommentsPanel
		comments={data.comments}
		currentReviewerId={data.reviewerId}
		{basePath}
	/>
</div>
