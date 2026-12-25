<script lang="ts">
	import type { ReviewerComment } from '@ash/shared';
	import { LoaderCircle, Pencil, Send, Trash2 } from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import { toaster } from '#lib/toaster';

	interface Props {
		comments: ReviewerComment[];
		currentReviewerId: string;
		basePath: string;
	}

	let { comments, currentReviewerId, basePath }: Props = $props();

	let newBody = $state('');
	let adding = $state(false);
	let editingId = $state<string | null>(null);
	let editBody = $state('');
	let savingEdit = $state(false);
	let deletingId = $state<string | null>(null);
	let addFormEl = $state<HTMLFormElement | null>(null);

	function startEdit(comment: ReviewerComment) {
		editingId = comment.commentId;
		editBody = comment.body;
	}

	function cancelEdit() {
		editingId = null;
		editBody = '';
	}

	function handleComposerKeydown(e: KeyboardEvent) {
		if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && newBody.trim() && !adding) {
			e.preventDefault();
			addFormEl?.requestSubmit();
		}
	}
</script>

<StageCard
	title="Reviewer Comments"
	description="Internal discussion for ASH reviewers. Visible to the ACP agent for context — never submitted to Ari."
>
	<div class="space-y-4">
		{#if comments.length === 0}
			<p class="text-surface-500 text-sm">
				No reviewer comments yet. Leave a note below for other reviewers or the ACP agent.
			</p>
		{:else}
			<div class="space-y-3">
				{#each comments as comment (comment.commentId)}
					{@const isMine = comment.authorReviewerId === currentReviewerId}
					{@const wasEdited = comment.updatedAt !== comment.createdAt}
					<div class="border-surface-200-800 space-y-2 rounded-lg border p-3.5 text-sm">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<div class="flex flex-wrap items-center gap-2 text-xs">
								<span class="font-semibold">
									{comment.authorName || comment.authorReviewerId}
								</span>
								{#if isMine}
									<span class="badge preset-tonal-primary text-[10px]">You</span>
								{/if}
								<span class="text-surface-500">
									{new Date(comment.createdAt).toLocaleString()}
									{#if wasEdited}
										(edited)
									{/if}
								</span>
							</div>

							{#if isMine && editingId !== comment.commentId}
								<div class="flex items-center gap-1">
									<button
										type="button"
										class="btn btn-sm preset-tonal-surface h-7 px-2 text-xs"
										onclick={() => startEdit(comment)}
									>
										<Pencil class="h-3 w-3" />
										<span>Edit</span>
									</button>
									<form
										method="POST"
										action="{basePath}?/deleteComment"
										use:enhance={() => {
											deletingId = comment.commentId;
											return async ({ result, update }) => {
												await update({ reset: false });
												deletingId = null;
												if (result.type === 'success') {
													toaster.info({ title: 'Comment deleted' });
												} else if (result.type === 'failure') {
													toaster.error({
														title: 'Could not delete comment',
														description: String(result.data?.error ?? 'Delete failed.')
													});
												}
											};
										}}
									>
										<input type="hidden" name="commentId" value={comment.commentId} />
										<button
											type="submit"
											class="btn btn-sm preset-tonal-surface h-7 px-2 text-xs"
											disabled={deletingId === comment.commentId}
										>
											<Trash2 class="h-3 w-3" />
											<span>Delete</span>
										</button>
									</form>
								</div>
							{/if}
						</div>

						{#if editingId === comment.commentId}
							<form
								method="POST"
								action="{basePath}?/editComment"
								class="space-y-2"
								use:enhance={() => {
									savingEdit = true;
									return async ({ result, update }) => {
										await update({ reset: false });
										savingEdit = false;
										if (result.type === 'success') {
											cancelEdit();
											toaster.success({ title: 'Comment updated' });
										} else if (result.type === 'failure') {
											toaster.error({
												title: 'Could not update comment',
												description: String(result.data?.error ?? 'Update failed.')
											});
										}
									};
								}}
							>
								<input type="hidden" name="commentId" value={comment.commentId} />
								<textarea
									name="body"
									rows="3"
									class="textarea w-full text-sm"
									bind:value={editBody}
								></textarea>
								<div class="flex justify-end gap-2">
									<button
										type="button"
										class="btn btn-sm preset-tonal-surface"
										onclick={cancelEdit}
									>
										Cancel
									</button>
									<button
										type="submit"
										class="btn btn-sm preset-filled-primary-500"
										disabled={savingEdit || !editBody.trim()}
									>
										{savingEdit ? 'Saving…' : 'Save'}
									</button>
								</div>
							</form>
						{:else}
							<p class="text-surface-700-300 whitespace-pre-wrap break-words leading-relaxed">
								{comment.body}
							</p>
						{/if}
					</div>
				{/each}
			</div>
		{/if}

		<form
			bind:this={addFormEl}
			method="POST"
			action="{basePath}?/addComment"
			class="border-surface-200-800 space-y-2 border-t pt-4"
			use:enhance={() => {
				adding = true;
				return async ({ result, update }) => {
					await update({ reset: false });
					adding = false;
					if (result.type === 'success') {
						newBody = '';
						toaster.success({ title: 'Comment added' });
					} else if (result.type === 'failure') {
						toaster.error({
							title: 'Could not post comment',
							description: String(result.data?.error ?? 'Failed to add comment.')
						});
					}
				};
			}}
		>
			<label class="label space-y-1.5">
				<span class="label-text text-xs font-medium">Add an internal comment</span>
				<textarea
					name="body"
					rows="3"
					class="textarea w-full text-sm"
					placeholder="Share context for other reviewers (Ctrl/Cmd+Enter to post)…"
					bind:value={newBody}
					onkeydown={handleComposerKeydown}
				></textarea>
			</label>
			<div class="flex items-center justify-between gap-2">
				<span class="text-surface-500 text-xs">
					Never sent to the maker or Ari.
				</span>
				<button
					type="submit"
					class="btn preset-filled-primary-500"
					disabled={adding || !newBody.trim()}
				>
					{#if adding}
						<LoaderCircle class="h-4 w-4 animate-spin" />
						<span>Posting…</span>
					{:else}
						<Send class="h-4 w-4" />
						<span>Post comment</span>
					{/if}
				</button>
			</div>
		</form>
	</div>
</StageCard>
