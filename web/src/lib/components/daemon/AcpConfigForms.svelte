<script lang="ts">
	import { onMount } from 'svelte';
	import {
		ArrowRight,
		Bot,
		CheckCircle2,
		LoaderCircle,
		RefreshCw,
		Search
	} from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import OptionCard from '#lib/components/OptionCard.svelte';
	import {
		DaemonClientError,
		getAcpCapabilities,
		patchDaemonConfig,
		type AcpProviderDetection
	} from '#lib/daemon-client';
	import { submitEnhancedAction } from '#lib/forms';
	import { toaster } from '#lib/toaster';
	import StageCard from './StageCard.svelte';

	type AcpProviderId = 'opencode' | 'antigravity' | 'claude' | 'grok';

	const ALL_PROVIDERS: ReadonlyArray<{ id: AcpProviderId; label: string; hint: string }> = [
		{ id: 'opencode', label: 'OpenCode', hint: 'Supports automatic model listing.' },
		{ id: 'antigravity', label: 'Antigravity', hint: 'Uses the Antigravity ACP CLI.' },
		{ id: 'claude', label: 'Claude Code', hint: 'Uses claude-code-acp or claude.' },
		{ id: 'grok', label: 'Grok Build', hint: 'Supports automatic model listing.' }
	];

	interface Props {
		daemonUrl: string;
		daemonToken: string;
		selectProviderAction?: string;
		saveAction?: string;
		submitLabel?: string;
		showNextIcon?: boolean;
		initialProvider?: string;
		initialModel?: string;
	}

	let {
		daemonUrl,
		daemonToken,
		selectProviderAction = '?/selectProvider',
		saveAction = '?/saveAcp',
		submitLabel = 'Next',
		showNextIcon = true,
		initialProvider = '',
		initialModel = ''
	}: Props = $props();

	let scanning = $state(true);
	let loadingModels = $state(false);
	let selectingProvider = $state(false);
	let saving = $state(false);

	let detected = $state<AcpProviderDetection[]>([]);
	let selectedProvider = $state<AcpProviderId | ''>(
		(initialProvider as AcpProviderId | '') || ''
	);
	let confirmedProvider = $state<AcpProviderId | ''>(
		(initialProvider as AcpProviderId | '') || ''
	);
	let models = $state<string[]>([]);
	let modelSearch = $state('');
	let selectedModel = $state(initialModel);

	let stage1Error = $state<string | null>(null);
	let stage2Error = $state<string | null>(null);

	function errorText(err: unknown): string {
		if (err instanceof DaemonClientError) return err.message;
		return err instanceof Error ? err.message : String(err);
	}

	const detectedById = $derived(new Map(detected.map((d) => [d.id, d])));

	const filteredModels = $derived(
		modelSearch.trim()
			? models.filter((m) => m.toLowerCase().includes(modelSearch.trim().toLowerCase()))
			: models
	);

	async function loadModelsFor(provider: AcpProviderId) {
		loadingModels = true;
		stage2Error = null;
		try {
			const res = await getAcpCapabilities(daemonUrl, daemonToken, provider);
			detected = res.providers;
			models = res.models ?? [];
			confirmedProvider = provider;
		} catch (err) {
			stage2Error = errorText(err);
		} finally {
			loadingModels = false;
		}
	}

	async function scanProviders() {
		scanning = true;
		stage1Error = null;
		try {
			const res = await getAcpCapabilities(daemonUrl, daemonToken);
			detected = res.providers;
			if (!selectedProvider && res.configured?.provider) {
				selectedProvider = res.configured.provider;
			}
			if (!selectedModel && res.configured?.model) {
				selectedModel = res.configured.model;
			}
			if (selectedProvider) {
				await loadModelsFor(selectedProvider);
			}
		} catch (err) {
			stage1Error = errorText(err);
		} finally {
			scanning = false;
		}
	}

	onMount(() => {
		void scanProviders();
	});

	async function handleSelectProvider(actionUrl: URL) {
		stage1Error = null;
		if (!selectedProvider) {
			stage1Error = 'Choose an ACP provider to continue.';
			return;
		}
		selectingProvider = true;
		try {
			await loadModelsFor(selectedProvider);
			const safeData = new FormData();
			safeData.set('provider', selectedProvider);
			const res = await submitEnhancedAction(actionUrl, safeData);
			if (res.type === 'failure') {
				stage1Error = String(res.data?.error ?? 'Could not save provider selection.');
			}
		} catch (err) {
			const msg = errorText(err);
			stage1Error = msg;
			toaster.error({ title: 'ACP scan failed', description: msg });
		} finally {
			selectingProvider = false;
		}
	}

	async function handleSaveAcp(actionUrl: URL) {
		stage2Error = null;
		const provider = confirmedProvider || selectedProvider;
		const model = selectedModel.trim();
		if (!provider) {
			stage2Error = 'Select an ACP provider above first.';
			return;
		}
		if (!model) {
			stage2Error = 'Choose or enter a model ID.';
			return;
		}
		saving = true;
		try {
			await patchDaemonConfig(daemonUrl, daemonToken, {
				acp: { provider, model }
			});
			const safeData = new FormData();
			safeData.set('provider', provider);
			safeData.set('model', model);
			const res = await submitEnhancedAction(actionUrl, safeData);
			if (res.type === 'failure') {
				stage2Error = String(res.data?.error ?? 'Could not save ACP configuration.');
			}
		} catch (err) {
			const msg = errorText(err);
			stage2Error = msg;
			toaster.error({ title: 'Could not save ACP config', description: msg });
		} finally {
			saving = false;
		}
	}
</script>

<div class="space-y-6">
	<!-- Form 1: Choose ACP Provider -->
	<form
		method="POST"
		action={selectProviderAction}
		use:enhance={({ action, cancel }) => {
			cancel();
			void handleSelectProvider(action);
		}}
	>
		<StageCard
			title="Choose ACP Provider"
			description="ASH intentionally avoids assuming a default agent provider. Select which installed ACP agent your daemon should run for triage."
		>
			{#if scanning}
				<div class="grid gap-3 sm:grid-cols-2">
					{#each [1, 2, 3, 4] as n (n)}
						<div class="border-surface-200-800 space-y-2 rounded-lg border p-4">
							<div class="placeholder h-4 w-28 animate-pulse"></div>
							<div class="placeholder h-3 w-full animate-pulse"></div>
							<div class="placeholder h-3 w-20 animate-pulse"></div>
						</div>
					{/each}
				</div>
			{:else}
				<div class="grid gap-3 sm:grid-cols-2">
					{#each ALL_PROVIDERS as spec (spec.id)}
						{@const info = detectedById.get(spec.id)}
						{@const isSelected = selectedProvider === spec.id}
						<OptionCard selected={isSelected} class="flex flex-col gap-2 p-4">
							<div class="flex items-start justify-between gap-2">
								<div class="flex items-center gap-2.5">
									<input
										type="radio"
										class="radio"
										name="acpProviderChoice"
										value={spec.id}
										checked={isSelected}
										onchange={() => (selectedProvider = spec.id)}
									/>
									<span class="flex items-center gap-1.5 text-sm font-semibold">
										<Bot class="h-4 w-4" />
										<span>{spec.label}</span>
									</span>
								</div>
								<span
									class="badge text-xs {info
										? 'preset-tonal-success'
										: 'preset-tonal-surface'}"
								>
									{info ? 'Detected' : 'Not found'}
								</span>
							</div>
							<p class="text-surface-600-400 text-xs">{spec.hint}</p>
							{#if info}
								<p class="text-surface-500 truncate font-mono text-[11px]">{info.binaryPath}</p>
							{/if}
						</OptionCard>
					{/each}
				</div>

				{#if stage1Error}
					<p class="text-error-500 text-sm">{stage1Error}</p>
				{/if}

				<div class="flex flex-wrap items-center justify-end gap-3 pt-1">
					<button
						type="button"
						class="btn preset-tonal-surface"
						onclick={() => void scanProviders()}
						disabled={scanning || loadingModels}
					>
						<RefreshCw class="h-4 w-4 {scanning ? 'animate-spin' : ''}" />
						<span>Re-scan</span>
					</button>
					<button
						type="submit"
						class="btn preset-filled-primary-500"
						disabled={!selectedProvider || selectingProvider || loadingModels}
					>
						{#if selectingProvider || loadingModels}
							<LoaderCircle class="h-4 w-4 animate-spin" />
							<span>Loading models...</span>
						{:else}
							<span>Load models</span>
						{/if}
					</button>
				</div>
			{/if}
		</StageCard>
	</form>

	<!-- Form 2: Choose Model -->
	<form
		method="POST"
		action={saveAction}
		use:enhance={({ action, cancel }) => {
			cancel();
			void handleSaveAcp(action);
		}}
	>
		<StageCard
			title="Choose Model"
			description="Pick a discovered model or enter an exact model ID supported by your chosen ACP provider."
		>
			{#if !confirmedProvider || loadingModels}
				<p class="text-surface-500 text-xs">
					{loadingModels
						? `Querying available models for ${selectedProvider}...`
						: 'Select an ACP provider above to load its available models.'}
				</p>
				<div class="space-y-3">
					<div class="placeholder h-9 w-full {loadingModels ? 'animate-pulse' : ''}"></div>
					<div class="grid gap-2 sm:grid-cols-2">
						{#each [1, 2, 3, 4] as n (n)}
							<div class="placeholder h-10 w-full {loadingModels ? 'animate-pulse' : ''}"></div>
						{/each}
					</div>
				</div>
			{:else}
				<label class="label space-y-1.5">
					<span class="label-text text-sm font-medium">Model ID</span>
					<input
						type="text"
						class="input font-mono text-sm"
						placeholder="Enter exact model ID (no default assumed)"
						bind:value={selectedModel}
						autocomplete="off"
					/>
				</label>

				{#if models.length > 0}
					<div class="space-y-2.5 pt-1">
						<div class="relative">
							<Search class="text-surface-500 pointer-events-none absolute top-2.5 left-3 h-4 w-4" />
							<input
								type="search"
								class="input pl-9 text-sm"
								placeholder="Filter {models.length} discovered models..."
								bind:value={modelSearch}
							/>
						</div>
						<div
							class="border-surface-200-800 grid max-h-60 gap-1.5 overflow-y-auto rounded-lg border p-2 sm:grid-cols-2"
						>
							{#each filteredModels as modelId (modelId)}
								{@const active = selectedModel.trim() === modelId}
								<button
									type="button"
									class="flex items-center justify-between gap-2 rounded-md px-3 py-2 text-left font-mono text-xs transition-colors {active
										? 'preset-filled-primary-500'
										: 'hover:bg-surface-200-800/60'}"
									onclick={() => (selectedModel = modelId)}
								>
									<span class="truncate">{modelId}</span>
									{#if active}
										<CheckCircle2 class="h-3.5 w-3.5 shrink-0" />
									{/if}
								</button>
							{/each}
							{#if filteredModels.length === 0}
								<p class="text-surface-500 col-span-full py-3 text-center text-xs">
									No models match "{modelSearch}".
								</p>
							{/if}
						</div>
					</div>
				{:else}
					<p class="text-surface-500 text-xs">
						This provider did not return an automatic model list. Enter your desired model ID above.
					</p>
				{/if}
			{/if}

			{#if stage2Error}
				<p class="text-error-500 text-sm">{stage2Error}</p>
			{/if}

			<div class="flex items-center justify-end pt-2">
				<button
					type="submit"
					class="btn preset-filled-primary-500"
					disabled={!confirmedProvider || !selectedModel.trim() || saving}
				>
					{#if saving}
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
