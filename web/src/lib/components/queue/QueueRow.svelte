<script lang="ts">
	import {
		Bot,
		CheckCheck,
		Clock,
		ExternalLink,
		LoaderCircle,
		Package,
		Play,
		User
	} from '@lucide/svelte';
	import { formatHours, type MergedQueueItem } from '#lib/queue';

	interface Props {
		item: MergedQueueItem;
		canTriage: boolean;
		triageStarting?: boolean;
		markingSubmitted?: boolean;
		onTriage: (item: MergedQueueItem) => void;
		onMarkSubmitted?: (item: MergedQueueItem) => void;
	}

	let {
		item,
		canTriage,
		triageStarting = false,
		markingSubmitted = false,
		onTriage,
		onMarkSubmitted
	}: Props = $props();

	const rec = $derived(item.coordinator?.recommendation ?? null);
	const recBadge = $derived.by(() => {
		if (item.triageState === 'triaging') {
			return { label: 'Triaging…', tone: 'preset-tonal-primary' };
		}
		if (rec) {
			if (rec.decision === 'approved') {
				return { label: 'Recommend Approve', tone: 'preset-tonal-success' };
			}
			if (rec.decision === 'changes') {
				return { label: 'Recommend Changes', tone: 'preset-tonal-warning' };
			}
			return { label: 'Recommend Reject', tone: 'preset-tonal-error' };
		}
		return { label: 'Untriaged', tone: 'preset-tonal-surface' };
	});

	const reviewHref = $derived(
		`/dashboard/queue/${encodeURIComponent(item.programSlug)}/${encodeURIComponent(item.projectId)}`
	);
</script>

<article
	class="border-surface-200-800 bg-surface-100-900/50 hover:bg-surface-100-900 flex flex-col gap-3 rounded-lg border p-3 transition-colors sm:flex-row sm:items-center"
>
	<a href={reviewHref} class="flex min-w-0 flex-1 items-center gap-3">
		{#if item.thumb}
			<img
				src={item.thumb}
				alt=""
				class="bg-surface-200-800 h-11 w-16 shrink-0 rounded-md object-cover"
				loading="lazy"
			/>
		{:else}
			<div
				class="bg-surface-200-800 text-surface-500 flex h-11 w-16 shrink-0 items-center justify-center rounded-md"
			>
				<Package class="h-4 w-4" />
			</div>
		{/if}

		<div class="min-w-0 flex-1 space-y-1">
			<div class="flex flex-wrap items-center gap-1.5">
				<span class="truncate text-sm font-semibold">{item.title}</span>
				{#if item.priority}
					<span class="badge preset-tonal-warning text-[10px]">Priority</span>
				{/if}
				{#if item.isUpdate}
					<span class="badge preset-tonal-surface text-[10px]">Update</span>
				{/if}
				{#if item.track === 'hardware'}
					<span class="badge preset-outlined-surface-200-800 text-[10px]">Hardware</span>
				{/if}
			</div>

			<div class="text-surface-500 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs">
				<span class="flex items-center gap-1 truncate">
					<User class="h-3 w-3 shrink-0" />
					<span>{item.author}</span>
				</span>
				<span class="text-surface-700-300">{item.programName}</span>
				<span class="flex items-center gap-1">
					<Clock class="h-3 w-3 shrink-0" />
					<span>{formatHours(item.evidenceSeconds)}</span>
				</span>
				{#if item.ago}
					<span>{item.ago}</span>
				{/if}
				<span class="font-mono text-[11px]">{item.projectId}</span>
			</div>
		</div>
	</a>

	<div class="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
		{#if item.isMyAriHold}
			<span class="badge preset-tonal-primary text-xs">Your hold</span>
		{:else if item.isOtherAriHold && item.ariClaim}
			<span class="badge preset-tonal-warning text-xs">Held by {item.ariClaim.byName}</span>
		{/if}

		<span class="badge {recBadge.tone} flex items-center gap-1 text-xs">
			{#if item.triageState === 'triaging'}
				<LoaderCircle class="h-3 w-3 animate-spin" />
			{:else if rec}
				<Bot class="h-3 w-3" />
			{/if}
			<span>{recBadge.label}</span>
		</span>

		<div class="flex items-center gap-1.5">
			{#if !item.inLiveAriQueue && onMarkSubmitted}
				<button
					type="button"
					class="btn btn-sm preset-tonal-success"
					disabled={markingSubmitted}
					onclick={() => onMarkSubmitted(item)}
					title="Mark this review as submitted and remove it from your queue"
				>
					{#if markingSubmitted}
						<LoaderCircle class="h-3.5 w-3.5 animate-spin" />
					{:else}
						<CheckCheck class="h-3.5 w-3.5" />
					{/if}
					<span>Mark submitted</span>
				</button>
			{/if}

			<button
				type="button"
				class="btn btn-sm preset-tonal-surface"
				disabled={!canTriage || item.triageState === 'triaging' || triageStarting}
				onclick={() => onTriage(item)}
				title={canTriage ? 'Run ASH triage on your local daemon' : 'Connect your local daemon to triage'}
			>
				{#if triageStarting || item.triageState === 'triaging'}
					<LoaderCircle class="h-3.5 w-3.5 animate-spin" />
				{:else}
					<Play class="h-3.5 w-3.5" />
				{/if}
				<span>Triage</span>
			</button>

			<a
				href={item.ariUrl}
				target="_blank"
				rel="noreferrer"
				class="btn btn-sm preset-tonal-surface"
				title="Open in Ari"
				aria-label="Open {item.title} in Ari"
			>
				<ExternalLink class="h-3.5 w-3.5" />
			</a>
		</div>
	</div>
</article>
