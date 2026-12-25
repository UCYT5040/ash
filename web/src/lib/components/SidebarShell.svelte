<script lang="ts">
	import type { Snippet } from 'svelte';
	import { Navigation } from '@skeletonlabs/skeleton-svelte';

	interface Props {
		sidebarWidthClass?: string;
		mainMaxWidthClass?: string;
		header: Snippet;
		nav: Snippet;
		footer: Snippet;
		children: Snippet;
	}

	let {
		sidebarWidthClass = 'w-64',
		mainMaxWidthClass = 'max-w-5xl',
		header,
		nav,
		footer,
		children
	}: Props = $props();
</script>

<div class="bg-surface-50-950 flex h-screen w-full overflow-hidden">
	<Navigation
		layout="sidebar"
		class="border-surface-200-800 bg-surface-100-900/60 flex h-full shrink-0 flex-col border-r p-4 {sidebarWidthClass}"
	>
		<Navigation.Header class="shrink-0 pb-4">
			{@render header()}
		</Navigation.Header>

		<Navigation.Content class="min-h-0 flex-1 overflow-y-auto pb-4">
			{@render nav()}
		</Navigation.Content>

		<Navigation.Footer class="border-surface-200-800 mt-auto shrink-0 border-t pt-4">
			{@render footer()}
		</Navigation.Footer>
	</Navigation>

	<main class="min-w-0 flex-1 overflow-y-auto p-6 lg:p-10">
		<div class="mx-auto w-full {mainMaxWidthClass}">
			{@render children()}
		</div>
	</main>
</div>
