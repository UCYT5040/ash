<script lang="ts">
	import type { AriProject } from '@ash/shared';
	import { ExternalLink } from '@lucide/svelte';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import { formatHours } from '#lib/queue';

	interface Props {
		project: AriProject;
	}

	let { project }: Props = $props();
</script>

<div class="space-y-6">
	<StageCard title="Maker & Collaborators">
		<div class="space-y-3">
			{#each project.makers as maker (`${maker.email}-${maker.slackId ?? ''}`)}
				<div class="border-surface-200-800 flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3.5 text-xs">
					<div class="space-y-0.5">
						<div class="text-sm font-semibold">{maker.name}</div>
						<div class="text-surface-500">{maker.email}</div>
					</div>
					<div class="text-surface-500 flex flex-wrap gap-2 font-mono text-[11px]">
						{#if maker.slackId}
							<span class="badge preset-tonal-surface">{maker.slackId}</span>
						{/if}
						{#if maker.hackatimeUserId}
							<span class="badge preset-tonal-surface">HT {maker.hackatimeUserId}</span>
						{/if}
					</div>
				</div>
			{/each}

			{#if project.collaborators && project.collaborators.length > 0}
				<div class="border-surface-200-800 space-y-2 border-t pt-3">
					<div class="text-surface-500 text-xs font-medium">Collaborator Breakdown</div>
					{#each project.collaborators as col (col.makerId)}
						<div class="border-surface-200-800 space-y-1.5 rounded-lg border p-3 text-xs">
							<div class="flex flex-wrap items-center justify-between gap-2">
								<span class="font-semibold">{col.name}</span>
								<span class="text-surface-500">
									HT {formatHours(col.hackatimeSeconds)} · Devlogs {formatHours(col.devlogSeconds)} ·
									Lapses {formatHours(col.lapseSeconds)}
								</span>
							</div>
							{#if col.excluded}
								<div class="text-warning-500">
									Excluded ({formatHours(col.excluded.seconds)}): {col.excluded.reason}
								</div>
							{/if}
						</div>
					{/each}
				</div>
			{/if}
		</div>
	</StageCard>

	<StageCard title="Past Reviews (This Project)">
		{#if project.pastReviews.length === 0}
			<p class="text-surface-500 text-sm">No previous reviews for this project.</p>
		{:else}
			<div class="space-y-3">
				{#each project.pastReviews as rev (rev.reviewId)}
					<div class="border-surface-200-800 space-y-2 rounded-lg border p-3.5 text-xs">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<div class="flex flex-wrap items-center gap-2">
								<span
									class="badge text-[10px] capitalize {rev.decision === 'approved'
										? 'preset-tonal-success'
										: rev.decision === 'changes'
											? 'preset-tonal-warning'
											: 'preset-tonal-error'}"
								>
									{rev.decision}
								</span>
								<span class="font-medium">v{rev.version} · {rev.reviewerName}</span>
								<span class="text-surface-500">{rev.when}</span>
							</div>
							{#if rev.approvedSeconds !== null}
								<span class="text-surface-500">{formatHours(rev.approvedSeconds)}</span>
							{/if}
						</div>
						{#if rev.note}
							<p class="text-surface-700-300 whitespace-pre-wrap">{rev.note}</p>
						{/if}
						{#if rev.audit}
							<p class="text-surface-500 border-surface-200-800 border-t pt-2 whitespace-pre-wrap">
								{rev.audit}
							</p>
						{/if}
					</div>
				{/each}
			</div>
		{/if}
	</StageCard>

	<StageCard title="Maker's Past Approved Projects">
		{#if project.pastProjects.length === 0}
			<p class="text-surface-500 text-sm">No earlier approved projects found for this maker.</p>
		{:else}
			<div class="grid gap-3 sm:grid-cols-2">
				{#each project.pastProjects as past (past.recordUrl)}
					<div class="border-surface-200-800 space-y-2 rounded-lg border p-3 text-xs">
						{#if past.screenshotUrl}
							<img
								src={past.screenshotUrl}
								alt=""
								class="bg-surface-950 h-28 w-full rounded-md object-cover"
								loading="lazy"
							/>
						{/if}
						<div class="flex flex-wrap items-center justify-between gap-2">
							<span class="font-medium">{past.programs.join(', ') || 'Past project'}</span>
							<span class="badge preset-tonal-surface">{formatHours(past.creditedSeconds)}</span>
						</div>
						{#if past.description}
							<p class="text-surface-600-400 line-clamp-3">{past.description}</p>
						{/if}
						<div class="flex flex-wrap gap-3 pt-1">
							{#if past.codeUrl}
								<a
									href={past.codeUrl}
									target="_blank"
									rel="noreferrer"
									class="text-primary-500 inline-flex items-center gap-1 hover:underline"
								>
									<span>Repo</span>
									<ExternalLink class="h-3 w-3" />
								</a>
							{/if}
							{#if past.playableUrl}
								<a
									href={past.playableUrl}
									target="_blank"
									rel="noreferrer"
									class="text-primary-500 inline-flex items-center gap-1 hover:underline"
								>
									<span>Demo</span>
									<ExternalLink class="h-3 w-3" />
								</a>
							{/if}
						</div>
					</div>
				{/each}
			</div>
		{/if}
	</StageCard>
</div>
