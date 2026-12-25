<script lang="ts">
	import type { ProgramReviewGuide } from '@ash/shared';
	import { LoaderCircle, RotateCcw, Save } from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import { toaster } from '#lib/toaster';

	interface Props {
		guides: ProgramReviewGuide[];
		defaultGuide: string;
		knownPrograms: Array<{ id: string; name: string }>;
	}

	let { guides, defaultGuide, knownPrograms }: Props = $props();

	let selectedSlug = $state('*');

	const guidesBySlug = $derived(new Map(guides.map((g) => [g.programSlug, g])));
	const currentSaved = $derived(guidesBySlug.get(selectedSlug) ?? null);

	let content = $state(guides.find((g) => g.programSlug === '*')?.content ?? defaultGuide);
	let saving = $state(false);
	let resetting = $state(false);

	function selectProgram(slug: string) {
		selectedSlug = slug;
		content = guidesBySlug.get(slug)?.content ?? defaultGuide;
	}
</script>

<form
	method="POST"
	action="?/saveReviewGuide"
	class="space-y-4"
	use:enhance={({ action }) => {
		const isReset = action.search.includes('resetReviewGuide');
		if (isReset) resetting = true;
		else saving = true;
		return async ({ result, update }) => {
			await update({ reset: false });
			saving = false;
			resetting = false;
			if (result.type === 'success') {
				if (isReset) {
					content = defaultGuide;
				}
				toaster.success({
					title: isReset ? 'Review guide reset to default' : 'Review guide saved'
				});
			} else if (result.type === 'failure') {
				toaster.error({
					title: 'Could not save review guide',
					description: String(result.data?.error ?? 'Save failed.')
				});
			}
		};
	}}
>
	<input type="hidden" name="programSlug" value={selectedSlug} />

	<StageCard
		title="Program Review & Justification Guide"
		description="LLM-facing guidelines injected into every ACP triage prompt. Defaults are distilled from the Phantom Review Guidelines PDF."
	>
		<div class="space-y-4">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<label class="flex items-center gap-2 text-sm">
					<span class="text-surface-500 font-medium">Scope</span>
					<select
						class="select h-9 w-auto text-sm"
						value={selectedSlug}
						onchange={(e) => selectProgram((e.currentTarget as HTMLSelectElement).value)}
					>
						<option value="*">Default (All Programs)</option>
						{#each knownPrograms as prog (prog.id)}
							<option value={prog.id}>{prog.name}</option>
						{/each}
					</select>
				</label>

				{#if currentSaved}
					<span class="text-surface-500 text-xs">
						Custom guide saved {new Date(currentSaved.updatedAt).toLocaleString()}
					</span>
				{:else}
					<span class="text-surface-500 text-xs">Using built-in default guide</span>
				{/if}
			</div>

			<textarea
				name="content"
				rows="22"
				class="textarea font-mono text-xs leading-relaxed"
				bind:value={content}
			></textarea>
		</div>
	</StageCard>

	<div class="flex flex-wrap items-center justify-between gap-3">
		<button
			type="submit"
			formaction="?/resetReviewGuide"
			class="btn preset-tonal-surface"
			disabled={saving || resetting || !currentSaved}
		>
			<RotateCcw class="h-4 w-4" />
			<span>Reset to default</span>
		</button>

		<button type="submit" class="btn preset-filled-primary-500" disabled={saving || resetting}>
			{#if saving}
				<LoaderCircle class="h-4 w-4 animate-spin" />
				<span>Saving…</span>
			{:else}
				<Save class="h-4 w-4" />
				<span>Save review guide</span>
			{/if}
		</button>
	</div>
</form>
