<script lang="ts">
	import { ArrowLeft, ExternalLink } from '@lucide/svelte';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const rec = $derived(data.snapshot.latestRecommendation ?? null);
	const lease = $derived(data.snapshot.assignment?.daemonLease ?? null);
</script>

<div class="space-y-6">
	<a
		href="/dashboard/queue"
		class="text-surface-600-400 hover:text-surface-900-100 inline-flex items-center gap-1.5 text-sm"
	>
		<ArrowLeft class="h-4 w-4" />
		<span>Back to Queue</span>
	</a>

	<header class="flex flex-wrap items-start justify-between gap-4">
		<div class="space-y-1">
			<div class="text-surface-500 text-xs">{data.programName}</div>
			<h1 class="font-mono text-2xl font-bold tracking-tight">{data.projectId}</h1>
		</div>

		<a href={data.ariUrl} target="_blank" rel="noreferrer" class="btn preset-tonal-surface">
			<span>Open in Ari</span>
			<ExternalLink class="h-4 w-4" />
		</a>
	</header>

	<StageCard
		title="Review workspace"
		description="The full interactive review view is coming next. Current coordinator state is shown below."
	>
		<div class="grid gap-3 sm:grid-cols-2">
			<div class="border-surface-200-800 space-y-1 rounded-lg border p-3.5 text-xs">
				<div class="text-surface-500">Daemon Lease</div>
				{#if lease}
					<div class="font-mono font-medium">{lease.daemonId}</div>
					<div class="text-surface-500">{lease.status} · {lease.reviewerId}</div>
				{:else}
					<div class="text-surface-600-400">No active lease</div>
				{/if}
			</div>

			<div class="border-surface-200-800 space-y-1 rounded-lg border p-3.5 text-xs">
				<div class="text-surface-500">Latest Recommendation</div>
				{#if rec}
					<div class="font-semibold capitalize">{rec.decision}</div>
					<div class="text-surface-600-400">{rec.summary}</div>
				{:else}
					<div class="text-surface-600-400">Not triaged yet</div>
				{/if}
			</div>
		</div>
	</StageCard>
</div>
