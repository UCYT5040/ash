<script lang="ts">
	import type { ReviewerStyleProfile, StyleExample } from '@ash/shared';
	import { LoaderCircle, Save, Trash2, X } from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import { toaster } from '#lib/toaster';

	interface Props {
		profile: ReviewerStyleProfile | null;
		analyzing?: boolean;
	}

	let { profile, analyzing = false }: Props = $props();

	let overallSummary = $state(profile?.overallSummary ?? '');
	let mannerismsText = $state((profile?.mannerisms ?? []).join('\n'));
	let justificationStyle = $state(profile?.justificationStyle ?? '');
	let rejectionAuditStyle = $state(profile?.rejectionAuditStyle ?? '');
	let technicalFeaturesStyle = $state(profile?.technicalFeaturesStyle ?? '');
	let makerNoteStyle = $state(profile?.makerNoteStyle ?? '');
	let rejectMessageStyle = $state(profile?.rejectMessageStyle ?? '');
	let examples = $state<StyleExample[]>(profile?.examples ? [...profile.examples] : []);

	let saving = $state(false);
	let clearing = $state(false);

	// Sync when a newly sampled profile finishes and invalidateAll refreshes `profile`.
	let lastLoadedUpdatedAt = $state(profile?.updatedAt ?? '');
	$effect(() => {
		const nextStamp = profile?.updatedAt ?? '';
		if (nextStamp && nextStamp !== lastLoadedUpdatedAt) {
			lastLoadedUpdatedAt = nextStamp;
			overallSummary = profile?.overallSummary ?? '';
			mannerismsText = (profile?.mannerisms ?? []).join('\n');
			justificationStyle = profile?.justificationStyle ?? '';
			rejectionAuditStyle = profile?.rejectionAuditStyle ?? '';
			technicalFeaturesStyle = profile?.technicalFeaturesStyle ?? '';
			makerNoteStyle = profile?.makerNoteStyle ?? '';
			rejectMessageStyle = profile?.rejectMessageStyle ?? '';
			examples = profile?.examples ? [...profile.examples] : [];
		}
	});

	const serializedProfile = $derived.by(() =>
		JSON.stringify({
			overallSummary,
			mannerisms: mannerismsText
				.split('\n')
				.map((l) => l.trim())
				.filter(Boolean),
			justificationStyle,
			...(rejectionAuditStyle.trim() ? { rejectionAuditStyle } : {}),
			technicalFeaturesStyle,
			makerNoteStyle,
			rejectMessageStyle,
			examples,
			...(profile?.stats ? { stats: profile.stats } : {}),
			...(profile?.sourcesUsed ? { sourcesUsed: profile.sourcesUsed } : {}),
			...(profile?.sampledAt ? { sampledAt: profile.sampledAt } : {}),
			updatedAt: new Date().toISOString()
		})
	);

	function removeExample(id: string) {
		examples = examples.filter((e) => e.id !== id);
	}

	const kindLabels: Record<StyleExample['kind'], string> = {
		justification: 'Justification',
		rejectionAudit: 'Rejection Audit',
		technicalFeatures: 'Tech Features',
		makerNote: 'Maker Note',
		rejectMessage: 'Reject / Changes'
	};
</script>

{#if !profile}
	<StageCard
		title="Saved Style Profile"
		description={analyzing
			? 'Sampling and analyzing your past reviews…'
			: 'No style profile has been learned yet. Sample your past Ari or Horizons reviews above to generate one.'}
	>
		{#if analyzing}
			<div class="space-y-4">
				<div class="flex flex-wrap gap-2">
					<div class="placeholder h-5 w-28 animate-pulse rounded-full"></div>
					<div class="placeholder h-5 w-20 animate-pulse rounded-full"></div>
					<div class="placeholder h-5 w-32 animate-pulse rounded-full"></div>
				</div>
				<div class="space-y-1.5">
					<div class="placeholder h-3.5 w-36 animate-pulse"></div>
					<div class="placeholder h-20 w-full animate-pulse rounded-md"></div>
				</div>
				<div class="space-y-1.5">
					<div class="placeholder h-3.5 w-48 animate-pulse"></div>
					<div class="placeholder h-24 w-full animate-pulse rounded-md"></div>
				</div>
				<div class="grid gap-4 sm:grid-cols-2">
					<div class="space-y-1.5">
						<div class="placeholder h-3.5 w-40 animate-pulse"></div>
						<div class="placeholder h-20 w-full animate-pulse rounded-md"></div>
					</div>
					<div class="space-y-1.5">
						<div class="placeholder h-3.5 w-44 animate-pulse"></div>
						<div class="placeholder h-20 w-full animate-pulse rounded-md"></div>
					</div>
				</div>
			</div>
		{:else}
			<p class="text-surface-500 text-xs">
				Once generated, your style summary, mannerisms, and verbatim excerpts will appear here and
				be injected into ACP triage prompts automatically.
			</p>
		{/if}
	</StageCard>
{:else}
	<form
		method="POST"
		action="?/saveStyleProfile"
		class="space-y-6"
		use:enhance={({ action }) => {
			const isClear = action.search.includes('clearStyleProfile');
			if (isClear) clearing = true;
			else saving = true;
			return async ({ result, update }) => {
				await update({ reset: false });
				saving = false;
				clearing = false;
				if (result.type === 'success') {
					toaster.success({
						title: isClear ? 'Style profile cleared' : 'Style profile saved'
					});
				} else if (result.type === 'failure') {
					toaster.error({
						title: 'Could not save style profile',
						description: String(result.data?.error ?? 'Save failed.')
					});
				}
			};
		}}
	>
		<input type="hidden" name="profileJson" value={serializedProfile} />

		<StageCard
			title="Saved Style Profile"
			description="Edit any distilled guidance below — ASH feeds this to your ACP agent alongside the Program Review Guide."
		>
			<div class="flex flex-wrap items-center gap-2 text-xs">
				{#if profile.stats}
					<span class="badge preset-tonal-surface">
						{profile.stats.totalCount} reviews sampled
					</span>
					{#if profile.stats.ariCount > 0}
						<span class="badge preset-tonal-surface">{profile.stats.ariCount} Ari</span>
					{/if}
					{#if profile.stats.horizonsCount > 0}
						<span class="badge preset-tonal-surface">{profile.stats.horizonsCount} Horizons</span>
					{/if}
					<span class="badge preset-tonal-surface">
						{profile.stats.approvedCount} approved · {profile.stats.changesCount} changes · {profile.stats.rejectedCount} rejected
					</span>
					{#if profile.stats.avgJustificationWords !== undefined}
						<span class="badge preset-tonal-surface">
							~{Math.round(profile.stats.avgJustificationWords)} words/justification
						</span>
					{/if}
					{#if profile.stats.avgRejectionAuditWords !== undefined}
						<span class="badge preset-tonal-surface">
							~{Math.round(profile.stats.avgRejectionAuditWords)} words/reject audit
						</span>
					{/if}
				{/if}
				<span class="text-surface-500">
					Updated {new Date(profile.updatedAt).toLocaleString()}
				</span>
			</div>

			<div class="space-y-4">
				<label class="label space-y-1.5">
					<span class="label-text text-sm font-medium">Overall voice summary</span>
					<textarea rows="3" class="textarea text-sm" bind:value={overallSummary}></textarea>
				</label>

				<label class="label space-y-1.5">
					<span class="label-text text-sm font-medium">Mannerisms & habits (one per line)</span>
					<textarea
						rows="4"
						class="textarea text-sm"
						placeholder="Starts maker notes with 'Hey!'"
						bind:value={mannerismsText}
					></textarea>
				</label>

				<div class="grid gap-4 sm:grid-cols-2">
					<label class="label space-y-1.5">
						<span class="label-text text-sm font-medium">Approval justification style</span>
						<textarea rows="3" class="textarea text-sm" bind:value={justificationStyle}></textarea>
					</label>

					<label class="label space-y-1.5">
						<span class="label-text text-sm font-medium">
							Rejection & changes internal note style
						</span>
						<textarea
							rows="3"
							class="textarea text-sm"
							placeholder="Ultra-brief shorthand like 'bad screenshot', 'ai readme', or 'slop :/'"
							bind:value={rejectionAuditStyle}
						></textarea>
					</label>

					<label class="label space-y-1.5">
						<span class="label-text text-sm font-medium">
							Technical features style (Ari only)
						</span>
						<textarea rows="3" class="textarea text-sm" bind:value={technicalFeaturesStyle}></textarea>
					</label>

					<label class="label space-y-1.5">
						<span class="label-text text-sm font-medium">Maker note style (approvals)</span>
						<textarea rows="3" class="textarea text-sm" bind:value={makerNoteStyle}></textarea>
					</label>

					<label class="label space-y-1.5 sm:col-span-2">
						<span class="label-text text-sm font-medium">Reject & changes message style</span>
						<textarea rows="3" class="textarea text-sm" bind:value={rejectMessageStyle}></textarea>
					</label>
				</div>
			</div>
		</StageCard>

		{#if examples.length > 0}
			<StageCard
				title="Verbatim Reference Examples"
				description="Real excerpts pulled from your sampled reviews to anchor tone and cadence."
			>
				<div class="space-y-3">
					{#each examples as ex (ex.id)}
						<div class="border-surface-200-800 space-y-1.5 rounded-lg border p-3 text-xs">
							<div class="flex flex-wrap items-center justify-between gap-2">
								<div class="flex flex-wrap items-center gap-1.5">
									<span class="badge preset-tonal-surface text-[10px]">
										{kindLabels[ex.kind]}
									</span>
									<span class="badge preset-tonal-surface text-[10px] capitalize">
										{ex.source}
									</span>
									<span class="badge preset-tonal-surface text-[10px] capitalize">
										{ex.decision}
									</span>
									{#if ex.projectTitle}
										<span class="text-surface-500">{ex.projectTitle}</span>
									{/if}
								</div>
								<button
									type="button"
									class="text-surface-500 hover:text-error-500 p-0.5"
									onclick={() => removeExample(ex.id)}
									title="Remove example"
								>
									<X class="h-3.5 w-3.5" />
								</button>
							</div>
							<p class="text-surface-700-300 whitespace-pre-wrap leading-relaxed">{ex.text}</p>
						</div>
					{/each}
				</div>
			</StageCard>
		{/if}

		<div class="flex flex-wrap items-center justify-between gap-3">
			<button
				type="submit"
				formaction="?/clearStyleProfile"
				class="btn preset-tonal-surface"
				disabled={saving || clearing}
			>
				<Trash2 class="h-4 w-4" />
				<span>Clear profile</span>
			</button>

			<button type="submit" class="btn preset-filled-primary-500" disabled={saving || clearing}>
				{#if saving}
					<LoaderCircle class="h-4 w-4 animate-spin" />
					<span>Saving…</span>
				{:else}
					<Save class="h-4 w-4" />
					<span>Save style profile</span>
				{/if}
			</button>
		</div>
	</form>
{/if}
