<script lang="ts">
	import type { AriProject } from '@ash/shared';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import { formatHours } from '#lib/queue';

	interface Props {
		project: AriProject;
	}

	let { project }: Props = $props();

	const NON_CODE_EXTS = new Set(['.md', '.txt', '.json', '.yaml', '.yml', '.toml', '.lock', '.csv']);

	function isNonCode(filePath: string): boolean {
		const lower = filePath.toLowerCase();
		for (const ext of NON_CODE_EXTS) {
			if (lower.endsWith(ext)) return true;
		}
		return false;
	}

	const sortedFiles = $derived(
		project.fileHours ? [...project.fileHours].sort((a, b) => b.seconds - a.seconds) : null
	);

	const hourBuckets = $derived([
		{ label: 'Hackatime', seconds: project.hours.hackatimeSeconds },
		{ label: 'Devlogs', seconds: project.hours.devlogSeconds },
		{ label: 'Lapses', seconds: project.hours.lapseSeconds },
		{ label: 'After last commit', seconds: project.hours.afterLastCommitSeconds },
		{ label: 'AI discounted', seconds: project.hours.aiDiscountedSeconds },
		{ label: 'Program total', seconds: project.hours.programSeconds }
	]);
</script>

<div class="space-y-6">
	<StageCard title="Hours Breakdown">
		<div class="grid gap-3 sm:grid-cols-3">
			{#each hourBuckets as b (b.label)}
				<div class="border-surface-200-800 space-y-1 rounded-lg border p-3.5">
					<div class="text-surface-500 text-xs">{b.label}</div>
					<div class="text-lg font-semibold">{formatHours(b.seconds)}</div>
				</div>
			{/each}
		</div>

		{#if project.automaticCutNotes.length > 0}
			<div class="border-warning-500/30 bg-warning-500/10 space-y-1 rounded-lg border p-3 text-xs">
				<div class="font-semibold">Automatic cuts</div>
				<ul class="list-disc space-y-0.5 pl-4">
					{#each project.automaticCutNotes as note, i (i)}
						<li>{note}</li>
					{/each}
				</ul>
			</div>
		{/if}
	</StageCard>

	{#if project.hackatimeProjects.length > 0}
		<StageCard title="Hackatime Projects">
			<div class="space-y-1.5 text-sm">
				{#each project.hackatimeProjects as hp (hp.name)}
					<div
						class="border-surface-200-800 flex items-center justify-between rounded-lg border px-3.5 py-2"
					>
						<span class="font-mono text-xs">{hp.name}</span>
						<span class="text-surface-500 text-xs">
							{hp.seconds !== null ? formatHours(hp.seconds) : 'Split unknown'}
						</span>
					</div>
				{/each}
			</div>
		</StageCard>
	{/if}

	<StageCard title="Per-File Hours">
		{#if !sortedFiles}
			<p class="text-surface-500 text-sm">Per-file hours were not captured for this submission.</p>
		{:else if sortedFiles.length === 0}
			<p class="text-surface-500 text-sm">No file-level hours recorded.</p>
		{:else}
			<div class="overflow-x-auto">
				<table class="w-full text-left text-xs">
					<thead>
						<tr class="border-surface-200-800 text-surface-500 border-b">
							<th class="py-2 pr-3 font-medium">File</th>
							<th class="px-3 py-2 font-medium">Status</th>
							<th class="py-2 pl-3 text-right font-medium">Time</th>
						</tr>
					</thead>
					<tbody>
						{#each sortedFiles as file (file.path)}
							{@const nonCode = isNonCode(file.path)}
							<tr class="border-surface-200-800/60 border-b last:border-b-0">
								<td class="py-2 pr-3">
									<div class="flex flex-wrap items-center gap-2">
										<span class="break-all font-mono">{file.path}</span>
										{#if nonCode}
											<span class="badge preset-tonal-warning text-[10px]">Non-code</span>
										{/if}
									</div>
								</td>
								<td class="text-surface-500 px-3 py-2 capitalize">{file.status}</td>
								<td class="py-2 pl-3 text-right font-medium">{formatHours(file.seconds)}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		{/if}
	</StageCard>
</div>
