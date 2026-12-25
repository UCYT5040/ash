<script lang="ts">
	import { CheckCircle2, Eye, EyeOff, KeyRound } from '@lucide/svelte';

	interface Props {
		label: string;
		labelHint?: string;
		value?: string;
		placeholder?: string;
		savedBanner?: string;
	}

	let {
		label,
		labelHint,
		value = $bindable(''),
		placeholder = '',
		savedBanner
	}: Props = $props();

	let revealed = $state(false);
</script>

<div class="space-y-3">
	{#if savedBanner}
		<div
			class="bg-success-500/10 border-success-500/30 text-success-700-300 flex items-center gap-2 rounded-lg border px-3 py-2 text-xs"
		>
			<CheckCircle2 class="h-4 w-4 shrink-0" />
			<span>{savedBanner}</span>
		</div>
	{/if}

	<label class="label space-y-1.5">
		<span class="label-text text-sm font-medium">
			{label}
			{#if labelHint}
				<span class="text-surface-500 font-normal">({labelHint})</span>
			{/if}
		</span>
		<div class="relative flex items-center">
			<KeyRound class="text-surface-500 pointer-events-none absolute left-3 h-4 w-4" />
			<input
				type={revealed ? 'text' : 'password'}
				class="input pr-10 pl-9 font-mono text-sm"
				{placeholder}
				bind:value
				autocomplete="off"
				spellcheck="false"
			/>
			<button
				type="button"
				class="text-surface-500 hover:text-surface-800-200 absolute right-2.5 p-1"
				onclick={() => (revealed = !revealed)}
				aria-label={revealed ? 'Hide value' : 'Show value'}
			>
				{#if revealed}
					<EyeOff class="h-4 w-4" />
				{:else}
					<Eye class="h-4 w-4" />
				{/if}
			</button>
		</div>
	</label>
</div>
