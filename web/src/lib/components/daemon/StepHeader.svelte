<script lang="ts">
	import { CheckCircle2 } from '@lucide/svelte';

	interface Props {
		title: string;
		completed?: boolean;
		optional?: boolean;
	}

	let { title, completed = false, optional = false }: Props = $props();
</script>

<header class="flex flex-wrap items-center gap-3">
	<h1 class="text-2xl font-bold tracking-tight">{title}</h1>
	{#if optional}
		<span class="badge preset-tonal-surface text-xs">Optional</span>
	{/if}
	{#if completed}
		<span class="badge preset-tonal-success flex items-center gap-1 text-xs">
			<CheckCircle2 class="h-3.5 w-3.5" />
			<span>Completed</span>
		</span>
	{/if}
</header>
