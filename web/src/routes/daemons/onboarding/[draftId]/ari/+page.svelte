<script lang="ts">
	import AriConfigForms from '#lib/components/daemon/AriConfigForms.svelte';
	import StepHeader from '#lib/components/daemon/StepHeader.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<div class="space-y-6">
	<StepHeader title="Ari & Programs" completed={data.draft.steps.ari.completed} />

	{#if data.draft.daemonToken}
		<AriConfigForms
			daemonUrl={data.draft.daemonUrl}
			daemonToken={data.draft.daemonToken}
			initialCookieConfigured={data.draft.steps.ari.cookieConfigured}
			initialAriBaseUrl={data.draft.steps.ari.ariBaseUrl ?? 'https://ari.hackclub.com'}
			initialEnrolledPrograms={data.draft.steps.ari.enrolledPrograms}
			initialDefaultProgram={data.draft.steps.ari.defaultProgram ?? ''}
			initialConcurrency={data.draft.steps.ari.backgroundTriageConcurrency}
		/>
	{/if}
</div>
