<script lang="ts">
	import { onMount } from 'svelte';
	import { ArrowRight, Plus, Trash2, Wrench } from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import { replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import DaemonStatusCard from '#lib/components/daemon/DaemonStatusCard.svelte';
	import { toaster } from '#lib/toaster';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const myDaemons = $derived(data.daemons.filter((d) => d.isMine));
	const otherDaemons = $derived(data.daemons.filter((d) => !d.isMine));

	onMount(() => {
		if (page.url.searchParams.get('onboarded') === '1') {
			toaster.success({
				title: 'Daemon added',
				description: 'Your local daemon is now connected and visible in the directory.'
			});
			replaceState('/dashboard/daemons', {});
		} else if (page.url.searchParams.get('unregistered') === '1') {
			toaster.info({
				title: 'Daemon unregistered',
				description: 'The daemon has been removed from the directory.'
			});
			replaceState('/dashboard/daemons', {});
		}
	});
</script>

<div class="space-y-8">
	<header class="flex flex-wrap items-center justify-between gap-4">
		<div class="space-y-1">
			<h1 class="text-2xl font-bold tracking-tight">Daemons</h1>
			<p class="text-surface-600-400 text-sm">
				Daemons run locally on reviewers' machines to execute checks, triage submissions, and launch
				demos.
			</p>
		</div>
		<a href="/daemons/new" class="btn preset-filled-primary-500">
			<Plus class="h-4 w-4" />
			<span>Add daemon</span>
		</a>
	</header>

	{#if data.inProgressDrafts.length > 0}
		<section class="space-y-3">
			<h2 class="text-surface-600-400 text-xs font-semibold tracking-wider uppercase">
				Setup in progress
			</h2>
			<div class="space-y-3">
				{#each data.inProgressDrafts as draft (draft.draftId)}
					<div
						class="card preset-tonal-primary border-primary-500/30 flex flex-wrap items-center justify-between gap-4 border p-4"
					>
						<div class="flex items-center gap-3">
							<div
								class="preset-filled-primary-500 flex h-9 w-9 items-center justify-center rounded-lg"
							>
								<Wrench class="h-4 w-4" />
							</div>
							<div>
								<div class="text-sm font-semibold">
									{draft.daemonId ? draft.daemonId : 'Unpaired daemon draft'}
								</div>
								<div class="text-surface-600-400 text-xs">
									{draft.completedCount} / 5 steps complete
								</div>
							</div>
						</div>

						<div class="flex items-center gap-2">
							<form method="POST" action="?/discardDraft" use:enhance>
								<input type="hidden" name="draftId" value={draft.draftId} />
								<button type="submit" class="btn btn-sm preset-tonal-surface">
									<Trash2 class="h-3.5 w-3.5" />
									<span>Discard</span>
								</button>
							</form>
							<a href={draft.resumeHref} class="btn btn-sm preset-filled-primary-500">
								<span>Resume</span>
								<ArrowRight class="h-3.5 w-3.5" />
							</a>
						</div>
					</div>
				{/each}
			</div>
		</section>
	{/if}

	<section class="space-y-3">
		<h2 class="text-surface-600-400 text-xs font-semibold tracking-wider uppercase">
			Your Daemons ({myDaemons.length})
		</h2>

		{#if myDaemons.length === 0}
			<p class="text-surface-500 text-sm">
				You have not registered a daemon yet.
				<a href="/daemons/new" class="anchor text-primary-500 font-medium underline underline-offset-2">
					Register one.
				</a>
			</p>
		{:else}
			<div class="grid gap-4 md:grid-cols-2">
				{#each myDaemons as daemon (daemon.daemonId)}
					<DaemonStatusCard {daemon} />
				{/each}
			</div>
		{/if}
	</section>

	<section class="space-y-3">
		<h2 class="text-surface-600-400 text-xs font-semibold tracking-wider uppercase">
			Team Daemons ({otherDaemons.length})
		</h2>
		{#if otherDaemons.length === 0}
			<p class="text-surface-500 text-sm">No other reviewers have registered a daemon yet.</p>
		{:else}
			<div class="grid gap-4 md:grid-cols-2">
				{#each otherDaemons as daemon (daemon.daemonId)}
					<DaemonStatusCard {daemon} />
				{/each}
			</div>
		{/if}
	</section>
</div>
