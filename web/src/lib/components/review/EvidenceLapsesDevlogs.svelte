<script lang="ts">
	import type { AriProject } from '@ash/shared';
	import { Clock, ExternalLink, Film } from '@lucide/svelte';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import { formatHours } from '#lib/queue';

	interface Props {
		project: AriProject;
	}

	let { project }: Props = $props();
</script>

<div class="space-y-6">
	<StageCard
		title="Lapses & Clips"
		description="{project.evidence.clips.length} recorded clip{project.evidence.clips.length === 1 ? '' : 's'}."
	>
		{#if project.evidence.clips.length === 0}
			<p class="text-surface-500 text-sm">No timelapse clips recorded.</p>
		{:else}
			<div class="grid gap-3 sm:grid-cols-2">
				{#each project.evidence.clips as clip (clip.id)}
					<div class="border-surface-200-800 space-y-2 rounded-lg border p-3 text-xs">
						{#if clip.thumbnailUrl}
							<img
								src={clip.thumbnailUrl}
								alt=""
								class="bg-surface-950 h-32 w-full rounded-md object-cover"
								loading="lazy"
							/>
						{:else}
							<div
								class="bg-surface-200-800 text-surface-500 flex h-24 w-full items-center justify-center rounded-md"
							>
								<Film class="h-5 w-5" />
							</div>
						{/if}
						<div class="flex items-center justify-between gap-2">
							<span class="badge preset-tonal-surface flex items-center gap-1 text-[11px]">
								<Clock class="h-3 w-3" />
								<span>{formatHours(clip.lengthSeconds)}</span>
							</span>
							<span class="text-surface-500">{clip.when}</span>
						</div>
						{#if clip.note}
							<p class="text-surface-700-300">{clip.note}</p>
						{/if}
						<div class="flex items-center justify-between gap-2 pt-1">
							<span class="text-surface-500 truncate">{clip.makerName ?? ''}</span>
							{#if clip.url}
								<a
									href={clip.url}
									target="_blank"
									rel="noreferrer"
									class="text-primary-500 inline-flex items-center gap-1 hover:underline"
								>
									<span>Watch</span>
									<ExternalLink class="h-3 w-3" />
								</a>
							{/if}
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</StageCard>

	<StageCard
		title="Devlogs"
		description="{project.evidence.devlogs.length} devlog entr{project.evidence.devlogs.length === 1 ? 'y' : 'ies'}."
	>
		{#if project.evidence.devlogs.length === 0}
			<p class="text-surface-500 text-sm">No devlogs recorded.</p>
		{:else}
			<div class="space-y-3">
				{#each project.evidence.devlogs as devlog (devlog.id)}
					<div class="border-surface-200-800 space-y-2 rounded-lg border p-3.5 text-xs">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<div class="text-surface-500">
								{devlog.makerName ? `${devlog.makerName} · ` : ''}{devlog.when}
							</div>
							<span class="badge preset-tonal-surface">{formatHours(devlog.seconds)}</span>
						</div>
						<p class="text-surface-700-300 leading-relaxed whitespace-pre-wrap">
							{devlog.markdown || devlog.text}
						</p>
					</div>
				{/each}
			</div>
		{/if}
	</StageCard>
</div>
