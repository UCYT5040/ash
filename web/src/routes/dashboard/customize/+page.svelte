<script lang="ts">
	import RejectMessagesSettings from '#lib/components/customize/RejectMessagesSettings.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<div class="space-y-6">
	<div class="space-y-1">
		<h1 class="text-2xl font-bold tracking-tight">Customize</h1>
		<p class="text-surface-500 text-sm">
			Personalize how ASH drafts deterministic rejections and triage messages.
		</p>
	</div>

	<section class="space-y-4">
		<h2 class="text-lg font-semibold tracking-tight">Reject Messages</h2>
		<RejectMessagesSettings initialConfig={data.preferences.rejectMessages} />
	</section>
</div>
