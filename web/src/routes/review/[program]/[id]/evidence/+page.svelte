<script lang="ts">
	import LocalDaemonBanner from '#lib/components/queue/LocalDaemonBanner.svelte';
	import EvidenceCommits from '#lib/components/review/EvidenceCommits.svelte';
	import EvidenceFilesHours from '#lib/components/review/EvidenceFilesHours.svelte';
	import EvidenceHistoryMaker from '#lib/components/review/EvidenceHistoryMaker.svelte';
	import EvidenceLapsesDevlogs from '#lib/components/review/EvidenceLapsesDevlogs.svelte';
	import EvidenceOverview from '#lib/components/review/EvidenceOverview.svelte';
	import { getReviewContext } from '#lib/review-context.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const review = getReviewContext();

	type EvidenceTab = 'overview' | 'commits' | 'lapses' | 'files' | 'history';
	let activeTab = $state<EvidenceTab>('overview');

	const basePath = $derived(
		`/review/${encodeURIComponent(data.programSlug)}/${encodeURIComponent(data.projectId)}`
	);

	const tabs = $derived([
		{ id: 'overview' as const, label: 'Overview & README' },
		{
			id: 'commits' as const,
			label: review.project
				? `Commits (${review.project.evidence.commits.length})`
				: 'Commits'
		},
		{
			id: 'lapses' as const,
			label: review.project
				? `Lapses & Devlogs (${review.project.evidence.clips.length + review.project.evidence.devlogs.length})`
				: 'Lapses & Devlogs'
		},
		{ id: 'files' as const, label: 'Files & Hours' },
		{ id: 'history' as const, label: 'History & Maker' }
	]);
</script>

<div class="space-y-6">
	<h1 class="text-2xl font-bold tracking-tight">Evidence</h1>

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

	<div class="flex flex-wrap gap-1.5" role="tablist" aria-label="Evidence sections">
		{#each tabs as tab (tab.id)}
			<button
				type="button"
				role="tab"
				aria-selected={activeTab === tab.id}
				class="btn btn-sm rounded-full {activeTab === tab.id
					? 'preset-filled-primary-500'
					: 'preset-tonal-surface'}"
				onclick={() => (activeTab = tab.id)}
			>
				{tab.label}
			</button>
		{/each}
	</div>

	{#if review.loadingProject && !review.project}
		<div class="space-y-3">
			<div class="placeholder h-40 w-full animate-pulse rounded-lg"></div>
			<div class="placeholder h-24 w-full animate-pulse rounded-lg"></div>
		</div>
	{:else if review.projectError}
		<p class="text-error-500 text-sm">{review.projectError}</p>
	{:else if !review.project}
		<p class="text-surface-500 text-sm">
			Connect your local daemon to load live Ari evidence for this submission.
		</p>
	{:else if activeTab === 'overview'}
		<EvidenceOverview project={review.project} readme={review.readme} />
	{:else if activeTab === 'commits'}
		<EvidenceCommits project={review.project} />
	{:else if activeTab === 'lapses'}
		<EvidenceLapsesDevlogs project={review.project} />
	{:else if activeTab === 'files'}
		<EvidenceFilesHours project={review.project} />
	{:else}
		<EvidenceHistoryMaker project={review.project} />
	{/if}
</div>
