<script lang="ts">
	import {
		BLOCKING_CHECK_CATALOG,
		defaultRejectMessagesConfig,
		formatRejectionMessage,
		type RejectMessageJoinStyle,
		type RejectMessagesConfig
	} from '@ash/shared';
	import { Copy, LoaderCircle, RotateCcw, Save } from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import OptionCard from '#lib/components/OptionCard.svelte';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import { toaster } from '#lib/toaster';

	interface Props {
		initialConfig: RejectMessagesConfig;
		saveAction?: string;
		resetAction?: string;
	}

	let {
		initialConfig,
		saveAction = '?/saveRejectMessages',
		resetAction = '?/resetRejectMessages'
	}: Props = $props();

	const defaults = defaultRejectMessagesConfig();

	let rejectionLeadIn = $state(initialConfig.rejectionLeadIn);
	let changesLeadIn = $state(initialConfig.changesLeadIn);
	let rejectionExit = $state(initialConfig.rejectionExit);
	let changesExit = $state(initialConfig.changesExit);
	let joinStyle = $state<RejectMessageJoinStyle>(initialConfig.joinStyle);
	let checkMessages = $state<Record<string, string>>({ ...initialConfig.checkMessages });

	let previewDecision = $state<'rejected' | 'changes'>('rejected');
	let previewCheckIds = $state<string[]>(['readme-exists']);
	let saving = $state(false);
	let resetting = $state(false);

	const currentConfig = $derived<RejectMessagesConfig>({
		rejectionLeadIn,
		changesLeadIn,
		rejectionExit,
		changesExit,
		joinStyle,
		checkMessages
	});

	const previewText = $derived(
		formatRejectionMessage(currentConfig, {
			decision: previewDecision,
			failedChecks: previewCheckIds.map((id) => ({
				checkId: id,
				title: BLOCKING_CHECK_CATALOG.find((c) => c.id === id)?.title
			}))
		})
	);

	function applyConfig(cfg: RejectMessagesConfig) {
		rejectionLeadIn = cfg.rejectionLeadIn;
		changesLeadIn = cfg.changesLeadIn;
		rejectionExit = cfg.rejectionExit;
		changesExit = cfg.changesExit;
		joinStyle = cfg.joinStyle;
		checkMessages = { ...cfg.checkMessages };
	}

	function togglePreviewCheck(id: string) {
		if (previewCheckIds.includes(id)) {
			previewCheckIds = previewCheckIds.filter((x) => x !== id);
		} else {
			previewCheckIds = [...previewCheckIds, id];
		}
	}

	function resetCheckMessage(id: string) {
		checkMessages = { ...checkMessages, [id]: defaults.checkMessages[id] ?? '' };
	}

	async function copyPreview() {
		try {
			await navigator.clipboard.writeText(previewText);
			toaster.success({ title: 'Preview copied' });
		} catch {
			toaster.error({ title: 'Could not copy preview' });
		}
	}
</script>

<div class="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
	<form
		method="POST"
		action={saveAction}
		class="space-y-6"
		use:enhance={({ action }) => {
			const isReset = action.search.includes('resetRejectMessages');
			if (isReset) resetting = true;
			else saving = true;
			return async ({ result, update }) => {
				await update({ reset: false });
				saving = false;
				resetting = false;
				if (result.type === 'success') {
					toaster.success({
						title: isReset ? 'Reject messages reset to defaults' : 'Reject messages saved'
					});
				} else if (result.type === 'failure') {
					toaster.error({
						title: 'Could not save reject messages',
						description: String(result.data?.error ?? 'Save failed.')
					});
				}
			};
		}}
	>
		<input type="hidden" name="configJson" value={JSON.stringify(currentConfig)} />

		<StageCard
			title="Lead-ins & Exits"
			description="Opening and closing text wrapped around failed blocking check messages."
		>
			<div class="grid gap-4 sm:grid-cols-2">
				<label class="label space-y-1.5">
					<span class="label-text text-sm font-medium">Rejection lead-in</span>
					<input
						type="text"
						class="input text-sm"
						placeholder="Hi,"
						bind:value={rejectionLeadIn}
					/>
				</label>

				<label class="label space-y-1.5">
					<span class="label-text text-sm font-medium">Changes lead-in</span>
					<input
						type="text"
						class="input text-sm"
						placeholder="Hi,"
						bind:value={changesLeadIn}
					/>
				</label>

				<label class="label space-y-1.5">
					<span class="label-text text-sm font-medium">Rejection exit</span>
					<input
						type="text"
						class="input text-sm"
						placeholder="Fix and reship!"
						bind:value={rejectionExit}
					/>
				</label>

				<label class="label space-y-1.5">
					<span class="label-text text-sm font-medium">Changes exit</span>
					<input
						type="text"
						class="input text-sm"
						placeholder="Fix and reship!"
						bind:value={changesExit}
					/>
				</label>
			</div>
		</StageCard>

		<StageCard
			title="Join Style"
			description="Choose how the lead-in, check messages, and exit are combined."
		>
			<div class="grid gap-3 sm:grid-cols-3">
				<OptionCard selected={joinStyle === 'spaces'} class="flex flex-col gap-1 p-4">
					<input
						type="radio"
						class="sr-only"
						name="joinStyleChoice"
						value="spaces"
						checked={joinStyle === 'spaces'}
						onchange={() => (joinStyle = 'spaces')}
					/>
					<span class="text-sm font-semibold">Spaces</span>
					<p class="text-surface-500 text-xs">Combine everything onto a single line.</p>
				</OptionCard>

				<OptionCard selected={joinStyle === 'lines'} class="flex flex-col gap-1 p-4">
					<input
						type="radio"
						class="sr-only"
						name="joinStyleChoice"
						value="lines"
						checked={joinStyle === 'lines'}
						onchange={() => (joinStyle = 'lines')}
					/>
					<span class="text-sm font-semibold">Lines</span>
					<p class="text-surface-500 text-xs">Place each item on its own line.</p>
				</OptionCard>

				<OptionCard selected={joinStyle === 'bullets'} class="flex flex-col gap-1 p-4">
					<input
						type="radio"
						class="sr-only"
						name="joinStyleChoice"
						value="bullets"
						checked={joinStyle === 'bullets'}
						onchange={() => (joinStyle = 'bullets')}
					/>
					<span class="text-sm font-semibold">Bullets</span>
					<p class="text-surface-500 text-xs">Separate lines prefixed with dashes (- ).</p>
				</OptionCard>
			</div>
		</StageCard>

		<StageCard
			title="Blocking Check Messages"
			description="When any of these static checks fail, ASH writes a deterministic rejection using these messages and skips ACP."
		>
			<div class="space-y-4">
				{#each BLOCKING_CHECK_CATALOG as spec (spec.id)}
					{@const val = checkMessages[spec.id] ?? ''}
					{@const isModified = val !== (defaults.checkMessages[spec.id] ?? '')}
					<div class="space-y-1.5">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<label for="check-msg-{spec.id}" class="flex items-center gap-2 text-sm font-medium">
								<span>{spec.title}</span>
								<span class="badge preset-tonal-surface font-mono text-[10px]">{spec.id}</span>
							</label>
							{#if isModified}
								<button
									type="button"
									class="text-surface-500 hover:text-surface-900-100 inline-flex items-center gap-1 text-xs"
									onclick={() => resetCheckMessage(spec.id)}
								>
									<RotateCcw class="h-3 w-3" />
									<span>Default</span>
								</button>
							{/if}
						</div>
						<textarea
							id="check-msg-{spec.id}"
							rows="2"
							class="textarea text-sm"
							value={val}
							oninput={(e) => {
								checkMessages = {
									...checkMessages,
									[spec.id]: (e.currentTarget as HTMLTextAreaElement).value
								};
							}}
						></textarea>
					</div>
				{/each}
			</div>
		</StageCard>

		<div class="flex flex-wrap items-center justify-between gap-3">
			<button
				type="submit"
				formaction={resetAction}
				class="btn preset-tonal-surface"
				disabled={saving || resetting}
				onclick={() => {
					applyConfig(defaultRejectMessagesConfig());
				}}
			>
				<RotateCcw class="h-4 w-4" />
				<span>Reset defaults</span>
			</button>

			<button type="submit" class="btn preset-filled-primary-500" disabled={saving || resetting}>
				{#if saving}
					<LoaderCircle class="h-4 w-4 animate-spin" />
					<span>Saving...</span>
				{:else}
					<Save class="h-4 w-4" />
					<span>Save changes</span>
				{/if}
			</button>
		</div>
	</form>

	<div class="self-start lg:sticky lg:top-6">
		<StageCard
			title="Live Preview"
			description="See how deterministic messages read with your current settings."
		>
			<div class="space-y-4">
				<div class="flex items-center gap-1.5">
					<button
						type="button"
						class="btn btn-sm rounded-full {previewDecision === 'rejected'
							? 'preset-filled-primary-500'
							: 'preset-tonal-surface'}"
						onclick={() => (previewDecision = 'rejected')}
					>
						Rejection
					</button>
					<button
						type="button"
						class="btn btn-sm rounded-full {previewDecision === 'changes'
							? 'preset-filled-primary-500'
							: 'preset-tonal-surface'}"
						onclick={() => (previewDecision = 'changes')}
					>
						Changes
					</button>
				</div>

				<div class="space-y-1.5">
					<div class="text-surface-500 text-xs font-medium">Simulated failed checks</div>
					<div class="flex flex-wrap gap-1.5">
						{#each BLOCKING_CHECK_CATALOG as spec (spec.id)}
							{@const active = previewCheckIds.includes(spec.id)}
							<button
								type="button"
								class="badge text-[11px] transition-colors {active
									? 'preset-filled-primary-500'
									: 'preset-tonal-surface'}"
								onclick={() => togglePreviewCheck(spec.id)}
							>
								{spec.title}
							</button>
						{/each}
					</div>
				</div>

				<div class="border-surface-200-800 bg-surface-950/60 min-h-24 rounded-lg border p-3.5 text-sm">
					{#if previewText}
						<p class="whitespace-pre-wrap break-words leading-relaxed">{previewText}</p>
					{:else}
						<p class="text-surface-500 text-xs">Select a check or add a lead-in/exit to preview.</p>
					{/if}
				</div>

				<button
					type="button"
					class="btn btn-sm preset-tonal-surface w-full"
					disabled={!previewText}
					onclick={() => void copyPreview()}
				>
					<Copy class="h-3.5 w-3.5" />
					<span>Copy preview</span>
				</button>
			</div>
		</StageCard>
	</div>
</div>
