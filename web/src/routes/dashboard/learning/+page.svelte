<script lang="ts">
	import GlobalReportsPanel from '#lib/components/learning/GlobalReportsPanel.svelte';
	import RecentEditsPanel from '#lib/components/learning/RecentEditsPanel.svelte';
	import ReviewGuideEditor from '#lib/components/learning/ReviewGuideEditor.svelte';
	import StyleProfileEditor from '#lib/components/learning/StyleProfileEditor.svelte';
	import StyleTrainingPanel from '#lib/components/learning/StyleTrainingPanel.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let activeTab = $state<'style' | 'edits' | 'guide' | 'global'>('style');
	let trainingStyle = $state(false);

	const openReportsCount = $derived(
		data.globalReports.filter((r) => r.status === 'open').length
	);
</script>

<div class="space-y-6">
	<div class="space-y-1">
		<h1 class="text-2xl font-bold tracking-tight">Learning</h1>
		<p class="text-surface-500 text-sm">
			Train ASH on your past Ari and Horizons reviews, refine from edits, and track shared static-check gaps.
		</p>
	</div>

	<div class="border-surface-200-800 flex flex-wrap gap-2 border-b pb-3">
		<button
			type="button"
			class="btn btn-sm rounded-full {activeTab === 'style'
				? 'preset-filled-primary-500'
				: 'preset-tonal-surface'}"
			onclick={() => (activeTab = 'style')}
		>
			Style Profile
		</button>
		<button
			type="button"
			class="btn btn-sm rounded-full {activeTab === 'edits'
				? 'preset-filled-primary-500'
				: 'preset-tonal-surface'}"
			onclick={() => (activeTab = 'edits')}
		>
			<span>Recent Edits</span>
			{#if data.editStats.unanalyzedEdits > 0}
				<span class="badge preset-tonal-warning ml-1 text-[10px]">
					{data.editStats.unanalyzedEdits}
				</span>
			{/if}
		</button>
		<button
			type="button"
			class="btn btn-sm rounded-full {activeTab === 'guide'
				? 'preset-filled-primary-500'
				: 'preset-tonal-surface'}"
			onclick={() => (activeTab = 'guide')}
		>
			Program Review Guide
		</button>
		<button
			type="button"
			class="btn btn-sm rounded-full {activeTab === 'global'
				? 'preset-filled-primary-500'
				: 'preset-tonal-surface'}"
			onclick={() => (activeTab = 'global')}
		>
			<span>Global</span>
			{#if openReportsCount > 0}
				<span class="badge preset-tonal-warning ml-1 text-[10px]">
					{openReportsCount}
				</span>
			{/if}
		</button>
	</div>

	{#if activeTab === 'style'}
		<div class="space-y-6">
			<StyleTrainingPanel
				daemonLinks={data.daemonLinks}
				hasRegisteredDaemons={data.hasRegisteredDaemons}
				knownPrograms={data.knownPrograms}
				onRunningChange={(r) => (trainingStyle = r)}
			/>
			<StyleProfileEditor profile={data.styleProfile} analyzing={trainingStyle} />
		</div>
	{:else if activeTab === 'edits'}
		<RecentEditsPanel
			edits={data.recentEdits}
			editStats={data.editStats}
			daemonLinks={data.daemonLinks}
			hasRegisteredDaemons={data.hasRegisteredDaemons}
		/>
	{:else if activeTab === 'guide'}
		<ReviewGuideEditor
			guides={data.reviewGuides}
			defaultGuide={data.defaultGuide}
			knownPrograms={data.knownPrograms}
		/>
	{:else}
		<GlobalReportsPanel reports={data.globalReports} reviewerNames={data.reviewerNames} />
	{/if}
</div>
