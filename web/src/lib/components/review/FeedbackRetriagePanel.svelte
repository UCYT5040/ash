<script lang="ts">
	import { ArrowUpRight, LoaderCircle, Play, Trash2 } from '@lucide/svelte';
	import type { FeedbackSummaryItem, ReviewFeedbackState } from '#lib/feedback';

	interface Props {
		summaryItems: FeedbackSummaryItem[];
		feedback: ReviewFeedbackState;
		canSend: boolean;
		busy: boolean;
		allowEmptyRun?: boolean;
		buttonLabel?: string;
		onSaveOverallComment: (comment: string) => Promise<void>;
		onSendFeedbackRetriage: (overallComment: string) => Promise<boolean | void>;
		onClearFeedback: () => Promise<void>;
	}

	let {
		summaryItems,
		feedback,
		canSend,
		busy,
		allowEmptyRun = false,
		buttonLabel = 'Send feedback & re-triage',
		onSaveOverallComment,
		onSendFeedbackRetriage,
		onClearFeedback
	}: Props = $props();

	let overallComment = $state(feedback.overallComment);
	let sending = $state(false);
	let clearing = $state(false);

	const hasContent = $derived(summaryItems.length > 0 || overallComment.trim().length > 0);

	const categoryLabel: Record<FeedbackSummaryItem['category'], string> = {
		'static-check': 'Check',
		'acp-check': 'ACP Check',
		demo: 'Demo',
		decision: 'Decision'
	};

	async function handleSend() {
		if (!canSend || busy || (!hasContent && !allowEmptyRun)) return;
		const submitted = overallComment;
		overallComment = '';
		sending = true;
		try {
			const ok = await onSendFeedbackRetriage(submitted);
			if (ok === false && !overallComment) {
				overallComment = submitted;
			}
		} catch {
			if (!overallComment) {
				overallComment = submitted;
			}
		} finally {
			sending = false;
		}
	}

	function handleKeydown(e: KeyboardEvent) {
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && canSend && !busy && (hasContent || allowEmptyRun)) {
			e.preventDefault();
			void handleSend();
		}
	}

	async function handleClear() {
		clearing = true;
		try {
			overallComment = '';
			await onClearFeedback();
		} finally {
			clearing = false;
		}
	}
</script>

<div class="card border-surface-200-800 bg-surface-100-900/60 space-y-2.5 border p-3.5 shadow-sm">
	<div class="flex items-center justify-between gap-2">
		<div class="flex items-center gap-2">
			<h2 class="text-sm font-semibold">Feedback & Re-triage</h2>
			<span class="badge preset-tonal-surface text-[11px]">
				{summaryItems.length} item{summaryItems.length === 1 ? '' : 's'}
			</span>
		</div>

		{#if hasContent}
			<button
				type="button"
				class="btn btn-sm preset-tonal-surface h-7 gap-1 px-2.5 text-xs"
				disabled={clearing || busy}
				onclick={() => void handleClear()}
			>
				<Trash2 class="h-3.5 w-3.5" />
				<span>Clear</span>
			</button>
		{/if}
	</div>

	{#if summaryItems.length === 0}
		<p class="text-surface-500 text-xs">
			No per-item comments or decision edits yet.
		</p>
	{:else}
		<div class="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
			{#each summaryItems as item (item.id)}
				<a
					href={item.targetHref}
					class="border-surface-200-800 hover:bg-surface-200-800/50 inline-flex max-w-full items-center gap-1.5 rounded-md border px-2 py-1 text-xs transition-colors"
					title={item.detail}
				>
					<span class="badge preset-tonal-surface shrink-0 text-[10px]">
						{categoryLabel[item.category]}
					</span>
					<span class="truncate font-medium">{item.label}</span>
					<span class="text-surface-500 hidden max-w-44 truncate sm:inline">{item.detail}</span>
					<ArrowUpRight class="text-surface-500 h-3 w-3 shrink-0" />
				</a>
			{/each}
		</div>
	{/if}

	<div class="space-y-1">
		<label for="retriage-overall-comment" class="label-text text-xs font-medium">
			Overall comment (optional)
		</label>
		<div
			class="border-surface-300-700 bg-surface-50-950/60 focus-within:border-primary-500 flex items-end gap-2 rounded-xl border p-1.5 pl-3 transition-colors"
		>
			<textarea
				id="retriage-overall-comment"
				rows="2"
				class="min-h-9 flex-1 resize-none border-0 bg-transparent py-1.5 text-xs outline-none placeholder:text-surface-500 focus:ring-0"
				placeholder="Any extra context or instructions for the re-triage... (Ctrl/Cmd+Enter to send)"
				bind:value={overallComment}
				onkeydown={handleKeydown}
				onblur={() => {
					if (overallComment !== feedback.overallComment) {
						void onSaveOverallComment(overallComment);
					}
				}}
			></textarea>

			<button
				type="button"
				class="btn-icon preset-filled-primary-500 h-9 w-9 shrink-0 rounded-full"
				aria-label={buttonLabel}
				title={buttonLabel}
				disabled={!canSend || busy || sending || (!hasContent && !allowEmptyRun)}
				onclick={() => void handleSend()}
			>
				{#if sending || busy}
					<LoaderCircle class="h-4 w-4 animate-spin" />
				{:else}
					<Play class="h-4 w-4" />
				{/if}
			</button>
		</div>
	</div>
</div>
