<script lang="ts">
	import ReviewGuideEditor from '#lib/components/learning/ReviewGuideEditor.svelte';
	import StyleProfileEditor from '#lib/components/learning/StyleProfileEditor.svelte';
	import StyleTrainingPanel from '#lib/components/learning/StyleTrainingPanel.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let activeTab = $state<'style' | 'guide'>('style');
</script>

<div class="space-y-6">
	<div class="space-y-1">
		<h1 class="text-2xl font-bold tracking-tight">Learning</h1>
		<p class="text-surface-500 text-sm">
			Train ASH on your past Ari and Horizons reviews and manage the program-wide LLM review guide.
		</p>
	</div>

	<div class="border-surface-200-800 flex gap-2 border-b pb-3">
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
			class="btn btn-sm rounded-full {activeTab === 'guide'
				? 'preset-filled-primary-500'
				: 'preset-tonal-surface'}"
			onclick={() => (activeTab = 'guide')}
		>
			Program Review Guide
		</button>
	</div>

	{#if activeTab === 'style'}
		<div class="space-y-6">
			<StyleTrainingPanel
				daemonLinks={data.daemonLinks}
				hasRegisteredDaemons={data.hasRegisteredDaemons}
				knownPrograms={data.knownPrograms}
			/>
			<StyleProfileEditor profile={data.styleProfile} />
		</div>
	{:else}
		<ReviewGuideEditor
			guides={data.reviewGuides}
			defaultGuide={data.defaultGuide}
			knownPrograms={data.knownPrograms}
		/>
	{/if}
</div>
