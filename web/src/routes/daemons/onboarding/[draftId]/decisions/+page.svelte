<script lang="ts">
	import DecisionsConfigForms from '#lib/components/daemon/DecisionsConfigForms.svelte';
	import StepHeader from '#lib/components/daemon/StepHeader.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<div class="space-y-6">
	<StepHeader
		title="Decisions AI"
		completed={data.draft.steps.decisions.completed}
		optional={true}
	/>

	{#if data.draft.daemonToken}
		<DecisionsConfigForms
			daemonUrl={data.draft.daemonUrl}
			daemonToken={data.draft.daemonToken}
			initialMode={data.draft.steps.decisions.mode}
			initialEndpoint={data.draft.steps.decisions.endpoint ?? ''}
			initialModel={data.draft.steps.decisions.model ?? ''}
		/>
	{/if}
</div>
