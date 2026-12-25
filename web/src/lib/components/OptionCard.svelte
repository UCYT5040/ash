<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		selected: boolean;
		tone?: 'primary' | 'warning';
		tag?: 'label' | 'button';
		type?: 'button' | 'submit';
		onclick?: () => void;
		class?: string;
		children: Snippet;
	}

	let {
		selected,
		tone = 'primary',
		tag = 'label',
		type = 'button',
		onclick,
		class: className = '',
		children
	}: Props = $props();

	const stateClass = $derived(
		selected
			? tone === 'warning'
				? 'border-warning-500 bg-warning-500/10'
				: 'border-primary-500 bg-primary-500/10'
			: 'border-surface-200-800 hover:bg-surface-200-800/40'
	);
</script>

{#if tag === 'button'}
	<button
		{type}
		{onclick}
		class="cursor-pointer rounded-lg border text-left transition-colors {stateClass} {className}"
	>
		{@render children()}
	</button>
{:else}
	<label class="cursor-pointer rounded-lg border transition-colors {stateClass} {className}">
		{@render children()}
	</label>
{/if}
