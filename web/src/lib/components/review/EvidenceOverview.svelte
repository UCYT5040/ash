<script lang="ts">
	import type { AriProject, AriProjectReadme } from '@ash/shared';
	import { ExternalLink } from '@lucide/svelte';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import { sanitizeHtml } from '#lib/sanitize';

	interface Props {
		project: AriProject;
		readme: AriProjectReadme | null;
	}

	let { project, readme }: Props = $props();

	const safeReadmeHtml = $derived(readme?.ok ? sanitizeHtml(readme.html) : '');
	const metaEntries = $derived(
		project.ship.meta ? Object.entries(project.ship.meta) : ([] as Array<[string, string | string[]]>)
	);
</script>

<div class="space-y-6">
	{#if project.update}
		<StageCard title="Update / Reship Note">
			<p class="text-surface-700-300 text-sm whitespace-pre-wrap">{project.update.message}</p>
		</StageCard>
	{/if}

	<StageCard title="Overview & Screenshot">
		<div class="space-y-4">
			{#if project.ship.thumbnailUrl}
				<div class="border-surface-200-800 overflow-hidden rounded-lg border">
					<a href={project.ship.thumbnailUrl} target="_blank" rel="noreferrer" class="block">
						<img
							src={project.ship.thumbnailUrl}
							alt="{project.ship.title} screenshot"
							class="max-h-96 w-full object-contain bg-surface-950"
						/>
					</a>
				</div>
			{/if}

			<p class="text-surface-700-300 text-sm leading-relaxed whitespace-pre-wrap">
				{project.ship.description || 'No description provided.'}
			</p>

			<div class="flex flex-wrap gap-2">
				{#if project.ship.repoUrl}
					<a
						href={project.ship.repoUrl}
						target="_blank"
						rel="noreferrer"
						class="btn btn-sm preset-tonal-surface"
					>
						<span>Repository</span>
						<ExternalLink class="h-3.5 w-3.5" />
					</a>
				{/if}
				{#if project.ship.demoUrl}
					<a
						href={project.ship.demoUrl}
						target="_blank"
						rel="noreferrer"
						class="btn btn-sm preset-tonal-surface"
					>
						<span>Live demo</span>
						<ExternalLink class="h-3.5 w-3.5" />
					</a>
				{/if}
				{#each project.ship.extraRepoUrls as extraUrl (extraUrl)}
					<a
						href={extraUrl}
						target="_blank"
						rel="noreferrer"
						class="btn btn-sm preset-tonal-surface"
					>
						<span>Extra repo</span>
						<ExternalLink class="h-3.5 w-3.5" />
					</a>
				{/each}
			</div>

			{#if metaEntries.length > 0}
				<dl class="border-surface-200-800 grid gap-2 border-t pt-4 text-xs sm:grid-cols-2">
					{#each metaEntries as [k, v] (k)}
						<div>
							<dt class="text-surface-500">{k}</dt>
							<dd class="text-surface-800-200 break-words font-medium">
								{Array.isArray(v) ? v.join(', ') : v}
							</dd>
						</div>
					{/each}
				</dl>
			{/if}
		</div>
	</StageCard>

	{#if project.fixes.length > 0}
		<StageCard title="Requested Fixes from Earlier Review">
			<div class="space-y-3">
				{#each project.fixes as fix (fix.reviewId)}
					<div class="border-surface-200-800 space-y-1 rounded-lg border p-3.5 text-xs">
						<div class="text-surface-500">
							v{fix.version} · {fix.reviewerName} · {fix.when}
						</div>
						<p class="text-surface-700-300 whitespace-pre-wrap">{fix.note}</p>
						{#if fix.audit}
							<p class="text-surface-500 border-surface-200-800 mt-2 border-t pt-2 whitespace-pre-wrap">
								{fix.audit}
							</p>
						{/if}
					</div>
				{/each}
			</div>
		</StageCard>
	{/if}

	<StageCard title="README">
		{#if !readme}
			<p class="text-surface-500 text-sm">README has not loaded yet.</p>
		{:else if !readme.ok}
			<p class="text-surface-500 text-sm">{readme.message}</p>
		{:else}
			<article class="prose prose-sm prose-invert max-w-none break-words">
				{@html safeReadmeHtml}
			</article>
		{/if}
	</StageCard>
</div>
