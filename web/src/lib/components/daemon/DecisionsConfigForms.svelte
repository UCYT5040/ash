<script lang="ts">
	import { onMount } from 'svelte';
	import {
		ArrowRight,
		Ban,
		LoaderCircle,
		Sparkles
	} from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import OptionCard from '#lib/components/OptionCard.svelte';
	import SecretInput from '#lib/components/SecretInput.svelte';
	import {
		DaemonClientError,
		getDaemonConfig,
		patchDaemonConfig,
		saveDecisionsSecret
	} from '#lib/daemon-client';
	import { submitEnhancedAction } from '#lib/forms';
	import { toaster } from '#lib/toaster';
	import StageCard from './StageCard.svelte';

	type DecisionsMode = 'unset' | 'disabled' | 'jev' | 'gemini';

	const PROVIDER_DEFAULTS = {
		gemini: {
			label: 'Gemini Decisions',
			endpoint: 'https://generativelanguage.googleapis.com/v1beta/decisions',
			model: 'gemini-decision-2',
			hint: 'Google Gemini Decisions API for screenshot and multimodal checks.'
		},
		jev: {
			label: 'Jev (Typesafe AI)',
			endpoint: 'https://api.typesafe.ai/v1/systemone',
			model: 'jev-latest',
			hint: 'Typesafe AI System One decision model.'
		}
	} as const;

	interface Props {
		daemonUrl: string;
		daemonToken: string;
		saveKeyAction?: string;
		saveAction?: string;
		submitLabel?: string;
		showNextIcon?: boolean;
		initialMode?: DecisionsMode;
		initialEndpoint?: string;
		initialModel?: string;
	}

	let {
		daemonUrl,
		daemonToken,
		saveKeyAction = '?/saveProviderKey',
		saveAction = '?/saveDecisions',
		submitLabel = 'Next',
		showNextIcon = true,
		initialMode = 'unset',
		initialEndpoint = '',
		initialModel = ''
	}: Props = $props();

	let loadingInitial = $state(true);
	let savingStage1 = $state(false);
	let savingStage2 = $state(false);

	let selectedMode = $state<DecisionsMode>(initialMode);
	let confirmedMode = $state<DecisionsMode>(initialMode);
	let apiKeyInput = $state('');
	let keyConfigured = $state({ jev: false, gemini: false });

	let endpoint = $state(initialEndpoint);
	let model = $state(initialModel);

	let stage1Error = $state<string | null>(null);
	let stage2Error = $state<string | null>(null);

	function errorText(err: unknown): string {
		if (err instanceof DaemonClientError) return err.message;
		return err instanceof Error ? err.message : String(err);
	}

	function applyDefaultsFor(mode: 'jev' | 'gemini', force = false) {
		if (force || !endpoint.trim()) endpoint = PROVIDER_DEFAULTS[mode].endpoint;
		if (force || !model.trim()) model = PROVIDER_DEFAULTS[mode].model;
	}

	onMount(async () => {
		try {
			const cfg = await getDaemonConfig(daemonUrl, daemonToken);
			keyConfigured = {
				jev: cfg.secrets.decisionsJev.configured,
				gemini: cfg.secrets.decisionsGemini.configured
			};
			if (cfg.resolved.decisions) {
				selectedMode = cfg.resolved.decisions.provider;
				confirmedMode = cfg.resolved.decisions.provider;
				endpoint = cfg.resolved.decisions.endpoint;
				model = cfg.resolved.decisions.model;
			}
		} catch (err) {
			stage1Error = errorText(err);
		} finally {
			loadingInitial = false;
		}
	});

	const hasActiveKey = $derived(
		selectedMode === 'jev'
			? keyConfigured.jev
			: selectedMode === 'gemini'
				? keyConfigured.gemini
				: false
	);

	const stage2Unlocked = $derived(confirmedMode === 'jev' || confirmedMode === 'gemini');

	async function handleStage1Submit(actionUrl: URL) {
		stage1Error = null;
		if (selectedMode === 'unset') {
			stage1Error = 'Choose a Decisions AI provider or select Skip / Disabled.';
			return;
		}

		savingStage1 = true;
		try {
			if (selectedMode === 'disabled') {
				await patchDaemonConfig(daemonUrl, daemonToken, { decisions: null });
				confirmedMode = 'disabled';
				const safeData = new FormData();
				safeData.set('mode', 'disabled');
				await submitEnhancedAction(actionUrl, safeData);
				return;
			}

			const trimmedKey = apiKeyInput.trim();
			if (trimmedKey) {
				await saveDecisionsSecret(daemonUrl, daemonToken, selectedMode, trimmedKey);
				keyConfigured = { ...keyConfigured, [selectedMode]: true };
				apiKeyInput = '';
			} else if (!keyConfigured[selectedMode]) {
				throw new Error(`Enter an API key for ${PROVIDER_DEFAULTS[selectedMode].label}.`);
			}

			confirmedMode = selectedMode;
			applyDefaultsFor(selectedMode, !endpoint.trim() || !model.trim());

			const safeData = new FormData();
			safeData.set('mode', selectedMode);
			const res = await submitEnhancedAction(actionUrl, safeData);
			if (res.type === 'failure') {
				stage1Error = String(res.data?.error ?? 'Could not save provider selection.');
			} else {
				toaster.success({
					title: 'API key saved',
					description: `${PROVIDER_DEFAULTS[selectedMode].label} key stored on your local daemon.`
				});
			}
		} catch (err) {
			const msg = errorText(err);
			stage1Error = msg;
			toaster.error({ title: 'Decisions AI setup failed', description: msg });
		} finally {
			savingStage1 = false;
		}
	}

	async function handleStage2Submit(actionUrl: URL) {
		stage2Error = null;
		if (confirmedMode !== 'jev' && confirmedMode !== 'gemini') {
			stage2Error = 'Select and save a provider key above first.';
			return;
		}
		savingStage2 = true;
		try {
			const trimmedEndpoint = endpoint.trim() || PROVIDER_DEFAULTS[confirmedMode].endpoint;
			const trimmedModel = model.trim() || PROVIDER_DEFAULTS[confirmedMode].model;
			await patchDaemonConfig(daemonUrl, daemonToken, {
				decisions: {
					provider: confirmedMode,
					endpoint: trimmedEndpoint,
					model: trimmedModel
				}
			});

			const safeData = new FormData();
			safeData.set('mode', confirmedMode);
			safeData.set('endpoint', trimmedEndpoint);
			safeData.set('model', trimmedModel);
			const res = await submitEnhancedAction(actionUrl, safeData);
			if (res.type === 'failure') {
				stage2Error = String(res.data?.error ?? 'Could not save Decisions AI settings.');
			}
		} catch (err) {
			const msg = errorText(err);
			stage2Error = msg;
			toaster.error({ title: 'Could not save Decisions AI config', description: msg });
		} finally {
			savingStage2 = false;
		}
	}
</script>

<div class="space-y-6">
	<!-- Form 1: Provider & API Key -->
	<form
		method="POST"
		action={saveKeyAction}
		use:enhance={({ action, cancel }) => {
			cancel();
			void handleStage1Submit(action);
		}}
	>
		<StageCard
			title="Provider & API Key"
			description="Decisions AI powers fast multimodal checks like verifying project screenshots. API keys stay in your local daemon's OS keychain."
			badge="Optional"
			badgeTone="surface"
		>
			{#if loadingInitial}
				<div class="grid gap-3 sm:grid-cols-3">
					{#each [1, 2, 3] as n (n)}
						<div class="placeholder h-24 w-full animate-pulse"></div>
					{/each}
				</div>
			{:else}
				<div class="grid gap-3 sm:grid-cols-3">
					{#each (['gemini', 'jev'] as const) as mode (mode)}
						{@const info = PROVIDER_DEFAULTS[mode]}
						{@const active = selectedMode === mode}
						<OptionCard selected={active} class="flex flex-col gap-2 p-4">
							<input
								type="radio"
								class="sr-only"
								name="decisionsMode"
								value={mode}
								checked={active}
								onchange={() => {
									selectedMode = mode;
									applyDefaultsFor(mode, true);
								}}
							/>
							<div class="flex items-center justify-between gap-2">
								<div class="flex items-center gap-1.5 text-sm font-semibold">
									<Sparkles class="h-4 w-4 shrink-0" />
									<span>{info.label}</span>
								</div>
								{#if keyConfigured[mode]}
									<span class="badge preset-tonal-success text-[10px]">Key saved</span>
								{/if}
							</div>
							<p class="text-surface-600-400 text-xs">{info.hint}</p>
						</OptionCard>
					{/each}

					<OptionCard selected={selectedMode === 'disabled'} class="flex flex-col gap-2 p-4">
						<input
							type="radio"
							class="sr-only"
							name="decisionsMode"
							value="disabled"
							checked={selectedMode === 'disabled'}
							onchange={() => (selectedMode = 'disabled')}
						/>
						<div class="flex items-center gap-1.5 text-sm font-semibold">
							<Ban class="h-4 w-4 shrink-0" />
							<span>Skip / Disabled</span>
						</div>
						<p class="text-surface-600-400 text-xs">
							Skip multimodal decision checks for now. You can enable this anytime later.
						</p>
					</OptionCard>
				</div>

				{#if selectedMode === 'jev' || selectedMode === 'gemini'}
					<div class="border-surface-200-800 border-t pt-4">
						<SecretInput
							label="{PROVIDER_DEFAULTS[selectedMode].label} API key"
							placeholder={hasActiveKey ? 'Leave blank to keep existing key' : 'Enter API key'}
							savedBanner={hasActiveKey
								? `A ${PROVIDER_DEFAULTS[selectedMode].label} API key is already saved on your daemon. Leave the field blank to keep it.`
								: undefined}
							bind:value={apiKeyInput}
						/>
					</div>
				{/if}

				{#if stage1Error}
					<p class="text-error-500 text-sm">{stage1Error}</p>
				{/if}

				<div class="flex items-center justify-end pt-1">
					<button
						type="submit"
						class="btn preset-filled-primary-500"
						disabled={selectedMode === 'unset' || savingStage1}
					>
						{#if savingStage1}
							<LoaderCircle class="h-4 w-4 animate-spin" />
							<span>Saving...</span>
						{:else if selectedMode === 'disabled'}
							<span>Skip & continue</span>
							<ArrowRight class="h-4 w-4" />
						{:else}
							<span>{hasActiveKey && !apiKeyInput.trim() ? 'Use saved key' : 'Save key'}</span>
						{/if}
					</button>
				</div>
			{/if}
		</StageCard>
	</form>

	<!-- Form 2: Endpoint & Model -->
	<form
		method="POST"
		action={saveAction}
		use:enhance={({ action, cancel }) => {
			cancel();
			void handleStage2Submit(action);
		}}
	>
		<StageCard
			title="Endpoint & Model"
			description="Customize the API endpoint or model name if using a proxy or newer release."
		>
			{#if !stage2Unlocked}
				<p class="text-surface-500 text-xs">
					{confirmedMode === 'disabled'
						? 'Decisions AI is disabled. Choose a provider above if you change your mind.'
						: 'Select a provider and save its API key above to customize the endpoint and model.'}
				</p>
				<div class="grid gap-4 sm:grid-cols-2">
					<div class="space-y-2">
						<div class="placeholder h-3.5 w-24"></div>
						<div class="placeholder h-10 w-full"></div>
					</div>
					<div class="space-y-2">
						<div class="placeholder h-3.5 w-20"></div>
						<div class="placeholder h-10 w-full"></div>
					</div>
				</div>
			{:else}
				<div class="grid gap-4 sm:grid-cols-2">
					<label class="label space-y-1.5">
						<span class="label-text text-sm font-medium">Endpoint URL</span>
						<input
							type="url"
							class="input font-mono text-xs"
							bind:value={endpoint}
							placeholder={PROVIDER_DEFAULTS[confirmedMode === 'jev' ? 'jev' : 'gemini'].endpoint}
						/>
					</label>
					<label class="label space-y-1.5">
						<span class="label-text text-sm font-medium">Model</span>
						<input
							type="text"
							class="input font-mono text-sm"
							bind:value={model}
							placeholder={PROVIDER_DEFAULTS[confirmedMode === 'jev' ? 'jev' : 'gemini'].model}
						/>
					</label>
				</div>
			{/if}

			{#if stage2Error}
				<p class="text-error-500 text-sm">{stage2Error}</p>
			{/if}

			<div class="flex items-center justify-end pt-2">
				<button
					type="submit"
					class="btn preset-filled-primary-500"
					disabled={!stage2Unlocked || savingStage2}
				>
					{#if savingStage2}
						<LoaderCircle class="h-4 w-4 animate-spin" />
						<span>Saving...</span>
					{:else}
						<span>{submitLabel}</span>
						{#if showNextIcon}
							<ArrowRight class="h-4 w-4" />
						{/if}
					{/if}
				</button>
			</div>
		</StageCard>
	</form>
</div>
