<script lang="ts">
	import { Check, Copy } from '@lucide/svelte';
	import { toaster } from '#lib/toaster';

	interface Props {
		command: string;
	}

	let { command }: Props = $props();
	let copied = $state(false);
	let resetTimer: ReturnType<typeof setTimeout> | null = null;

	async function handleCopy() {
		try {
			await navigator.clipboard.writeText(command);
			copied = true;
			if (resetTimer) clearTimeout(resetTimer);
			resetTimer = setTimeout(() => {
				copied = false;
			}, 1800);
			toaster.success({ title: 'Command copied', description: 'Paste it into your terminal.' });
		} catch {
			toaster.error({
				title: 'Copy failed',
				description: 'Select the command manually and copy it.'
			});
		}
	}
</script>

<div
	class="bg-surface-950 text-surface-100 border-surface-800 flex items-center gap-3 overflow-hidden rounded-lg border p-3"
>
	<div class="min-w-0 flex-1 overflow-x-auto py-0.5">
		<pre class="m-0 font-mono text-xs leading-relaxed whitespace-nowrap"><code>{command}</code></pre>
	</div>
	<button
		type="button"
		class="btn btn-sm preset-tonal-surface shrink-0"
		onclick={() => void handleCopy()}
	>
		{#if copied}
			<Check class="text-success-400 h-3.5 w-3.5" />
			<span>Copied</span>
		{:else}
			<Copy class="h-3.5 w-3.5" />
			<span>Copy</span>
		{/if}
	</button>
</div>
