<script lang="ts">
	import type { AriProject } from '@ash/shared';
	import { Clock, GitCommitHorizontal } from '@lucide/svelte';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import { formatHours } from '#lib/queue';

	interface Props {
		project: AriProject;
	}

	let { project }: Props = $props();
</script>

<StageCard
	title="Commits"
	description="{project.evidence.commits.length} commit{project.evidence.commits.length === 1 ? '' : 's'} linked to this submission."
>
	{#if project.evidence.commits.length === 0}
		<p class="text-surface-500 text-sm">No commits recorded.</p>
	{:else}
		<div class="space-y-2">
			{#each project.evidence.commits as commit (commit.id)}
				{@const highHours = commit.codingSeconds > 7200}
				<div
					class="rounded-lg border p-3 text-xs {highHours
						? 'border-warning-500/40 bg-warning-500/10'
						: 'border-surface-200-800'}"
				>
					<div class="flex flex-wrap items-start justify-between gap-2">
						<div class="flex min-w-0 items-start gap-2">
							<GitCommitHorizontal class="text-surface-500 mt-0.5 h-4 w-4 shrink-0" />
							<div class="min-w-0 space-y-1">
								<div class="text-surface-900-100 break-words font-medium">{commit.message}</div>
								<div class="text-surface-500 flex flex-wrap items-center gap-x-3 gap-y-0.5">
									<span class="font-mono">{commit.hash.slice(0, 7)}</span>
									<span>{commit.when}</span>
									<span class="text-success-500">+{commit.additions}</span>
									<span class="text-error-500">-{commit.deletions}</span>
									{#if commit.people.length > 0}
										<span>{commit.people.map((p) => p.label).join(', ')}</span>
									{/if}
								</div>
							</div>
						</div>

						<div class="flex shrink-0 items-center gap-2">
							{#if !commit.htSeen}
								<span class="badge preset-tonal-surface text-[10px]">No Hackatime</span>
							{/if}
							<span
								class="badge flex items-center gap-1 text-xs {highHours
									? 'preset-tonal-warning'
									: 'preset-tonal-surface'}"
							>
								<Clock class="h-3 w-3" />
								<span>{formatHours(commit.codingSeconds)}</span>
							</span>
						</div>
					</div>
				</div>
			{/each}
		</div>
	{/if}
</StageCard>
