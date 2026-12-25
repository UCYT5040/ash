<script lang="ts">
	import RunnerConfigForm from '#lib/components/daemon/RunnerConfigForm.svelte';
	import StepHeader from '#lib/components/daemon/StepHeader.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<div class="space-y-6">
	<StepHeader
		title="Runner & Sandbox"
		completed={data.draft.steps.runner.completed}
		optional={true}
	/>

	{#if data.draft.daemonToken}
		<RunnerConfigForm
			daemonUrl={data.draft.daemonUrl}
			daemonToken={data.draft.daemonToken}
			showSubmitButton={true}
			canSubmit={data.draft.canSubmit}
			missingStepsLabel={data.missingRequiredSteps.join(', ')}
		/>
	{/if}
</div>
