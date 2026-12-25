<script lang="ts">
	import { onMount } from 'svelte';
	import { ArrowRight } from '@lucide/svelte';
	import { replaceState } from '$app/navigation';
	import AshLogo from '#lib/components/AshLogo.svelte';
	import { toaster } from '#lib/toaster';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	onMount(() => {
		if (!data.errorMessage) return;
		toaster.error({
			title: data.errorTitle ?? 'Sign-in failed',
			description: data.errorMessage
		});
		replaceState('/', {});
	});
</script>

<main
	class="from-primary-500/20 via-surface-50-950 to-secondary-500/20 flex min-h-screen items-center justify-center bg-linear-to-br p-6"
>
	<div
		class="card preset-filled-surface-100-900 border-surface-200-800 flex w-full max-w-md flex-col items-center gap-6 border p-8 shadow-xl"
	>
		<AshLogo />
		<a
			href="/auth/continue"
			data-sveltekit-reload
			class="btn btn-lg preset-filled-primary-500 w-full"
		>
			<span>Continue</span>
			<ArrowRight />
		</a>
	</div>
</main>
