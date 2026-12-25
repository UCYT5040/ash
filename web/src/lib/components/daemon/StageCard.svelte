<script lang="ts">
	import type { Snippet } from 'svelte';

	interface Props {
		title: string;
		description?: string;
		badge?: string;
		badgeTone?: 'primary' | 'success' | 'warning' | 'surface';
		children: Snippet;
	}

	let { title, description, badge, badgeTone = 'surface', children }: Props = $props();

	const badgeClass = $derived(
		badgeTone === 'primary'
			? 'preset-tonal-primary'
			: badgeTone === 'success'
				? 'preset-tonal-success'
				: badgeTone === 'warning'
					? 'preset-tonal-warning'
					: 'preset-tonal-surface'
	);
</script>

<section
	class="card preset-filled-surface-100-900 border-surface-200-800 space-y-5 border p-6 shadow-sm"
>
	<div class="flex flex-wrap items-start justify-between gap-3">
		<div class="space-y-1">
			<h2 class="text-base font-semibold tracking-tight">{title}</h2>
			{#if description}
				<p class="text-surface-600-400 text-sm">{description}</p>
			{/if}
		</div>
		{#if badge}
			<span class="badge {badgeClass} text-xs">{badge}</span>
		{/if}
	</div>

	{@render children()}
</section>
