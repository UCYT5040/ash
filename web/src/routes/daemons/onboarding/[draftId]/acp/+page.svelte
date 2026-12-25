<script lang="ts">
	import AcpConfigForms from '#lib/components/daemon/AcpConfigForms.svelte';
	import StepHeader from '#lib/components/daemon/StepHeader.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<div class="space-y-6">
	<StepHeader title="ACP Agent" completed={data.draft.steps.acp.completed} />

	{#if data.draft.daemonToken}
		<AcpConfigForms
			daemonUrl={data.draft.daemonUrl}
			daemonToken={data.draft.daemonToken}
			initialProvider={data.draft.steps.acp.provider ?? ''}
			initialModel={data.draft.steps.acp.model ?? ''}
		/>
	{/if}
</div>
