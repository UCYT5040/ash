<script lang="ts">
	import { onMount } from 'svelte';
	import {
		ChevronDown,
		ChevronUp,
		Container,
		Globe,
		LoaderCircle,
		Shield,
		ShieldAlert
	} from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import OptionCard from '#lib/components/OptionCard.svelte';
	import {
		DaemonClientError,
		getBottlesCapabilities,
		getDaemonConfig,
		getDaemonDoctor,
		patchDaemonConfig,
		type BottlesCapabilitiesResponse,
		type DoctorReportResponse
	} from '#lib/daemon-client';
	import { submitEnhancedAction } from '#lib/forms';
	import { toaster } from '#lib/toaster';
	import StageCard from './StageCard.svelte';

	type BackendOption = 'auto' | 'podman' | 'docker' | 'bottles' | 'host';

	const BACKEND_OPTIONS: ReadonlyArray<{
		id: BackendOption;
		label: string;
		description: string;
		risky?: boolean;
	}> = [
		{ id: 'auto', label: 'Auto (recommended)', description: 'Prefer Podman, then Docker.' },
		{ id: 'podman', label: 'Podman', description: 'Rootless container isolation.' },
		{ id: 'docker', label: 'Docker', description: 'Docker container isolation.' },
		{ id: 'bottles', label: 'Bottles', description: 'Windows app isolation (Linux).' },
		{
			id: 'host',
			label: 'Host (unsandboxed)',
			description: 'Runs commands directly on your machine.',
			risky: true
		}
	];

	interface Props {
		daemonUrl: string;
		daemonToken: string;
		saveAction?: string;
		submitAction?: string;
		showSubmitButton?: boolean;
		canSubmit?: boolean;
		missingStepsLabel?: string;
		submitLabel?: string;
	}

	let {
		daemonUrl,
		daemonToken,
		saveAction = '?/saveOnly',
		submitAction = '?/saveAndSubmit',
		showSubmitButton = true,
		canSubmit = false,
		missingStepsLabel = '',
		submitLabel = 'Submit'
	}: Props = $props();

	let loading = $state(true);
	let saving = $state(false);
	let showLimits = $state(false);

	let backend = $state<BackendOption>('auto');
	let browser = $state<'default' | 'chromium'>('default');
	let chromiumPath = $state('');
	let bottleName = $state('');
	let defaultImage = $state('');
	let memoryLimit = $state('1g');
	let cpuLimit = $state(2);
	let pidsLimit = $state(256);
	let terminal = $state('');

	let doctor = $state<DoctorReportResponse | null>(null);
	let bottlesCap = $state<BottlesCapabilitiesResponse | null>(null);
	let errorMsg = $state<string | null>(null);

	function errorText(err: unknown): string {
		if (err instanceof DaemonClientError) return err.message;
		return err instanceof Error ? err.message : String(err);
	}

	const runnerDoctor = $derived(doctor?.checks.find((c) => c.name === 'runner'));

	onMount(async () => {
		try {
			const [cfg, doc, bottles] = await Promise.all([
				getDaemonConfig(daemonUrl, daemonToken),
				getDaemonDoctor(daemonUrl, daemonToken).catch(() => null),
				getBottlesCapabilities(daemonUrl, daemonToken).catch(() => null)
			]);
			doctor = doc;
			bottlesCap = bottles;

			backend = cfg.resolved.runner.backend;
			browser = cfg.resolved.runner.browser;
			chromiumPath = cfg.resolved.runner.chromiumPath ?? '';
			bottleName = cfg.resolved.runner.bottleName ?? '';
			defaultImage = cfg.resolved.runner.defaultImage ?? '';
			memoryLimit = cfg.resolved.runner.memoryLimit;
			cpuLimit = cfg.resolved.runner.cpuLimit;
			pidsLimit = cfg.resolved.runner.pidsLimit;
			terminal = cfg.resolved.runner.terminal ?? '';
		} catch (err) {
			errorMsg = errorText(err);
		} finally {
			loading = false;
		}
	});

	async function handleSubmit(actionUrl: URL, isFinalize: boolean) {
		errorMsg = null;
		saving = true;
		try {
			await patchDaemonConfig(daemonUrl, daemonToken, {
				runner: {
					backend,
					browser,
					chromiumPath: chromiumPath.trim() || null,
					bottleName: bottleName.trim() || null,
					defaultImage: defaultImage.trim() || null,
					memoryLimit: memoryLimit.trim() || null,
					cpuLimit: Number(cpuLimit) > 0 ? Number(cpuLimit) : null,
					pidsLimit: Number(pidsLimit) > 0 ? Math.round(Number(pidsLimit)) : null,
					terminal: terminal.trim() || null
				}
			});

			const safeData = new FormData();
			safeData.set('backend', backend);
			safeData.set('browser', browser);
			safeData.set('bottleName', bottleName.trim());

			const res = await submitEnhancedAction(actionUrl, safeData);
			if (res.type === 'failure') {
				errorMsg = String(res.data?.error ?? 'Could not save runner configuration.');
			} else if (!isFinalize) {
				toaster.success({
					title: 'Runner settings saved',
					description: 'Updated sandbox and browser preferences on your local daemon.'
				});
			}
		} catch (err) {
			const msg = errorText(err);
			errorMsg = msg;
			toaster.error({ title: 'Could not save runner config', description: msg });
		} finally {
			saving = false;
		}
	}
</script>

<form
	method="POST"
	action={showSubmitButton && canSubmit ? submitAction : saveAction}
	class="space-y-6"
	use:enhance={({ action, submitter, cancel }) => {
		cancel();
		const target = submitter?.getAttribute('formaction')
			? new URL(submitter.getAttribute('formaction')!, window.location.href)
			: action;
		const isFinalize =
			showSubmitButton && (target.search.includes('saveAndSubmit') || action.search.includes('saveAndSubmit'));
		void handleSubmit(target, isFinalize);
	}}
>
	<!-- Stage 1: Sandbox Backend & Browser -->
	<StageCard
		title="Sandbox Backend & Browser"
		description="Choose how your daemon isolates untrusted project commands and opens web demos."
		badge={runnerDoctor?.status === 'ok' ? runnerDoctor.detail : undefined}
		badgeTone="success"
	>
		{#if loading}
			<div class="grid gap-3 sm:grid-cols-2">
				{#each [1, 2, 3, 4] as n (n)}
					<div class="placeholder h-20 w-full animate-pulse"></div>
				{/each}
			</div>
		{:else}
			<div class="grid gap-3 sm:grid-cols-2">
				{#each BACKEND_OPTIONS as opt (opt.id)}
					{@const active = backend === opt.id}
					<OptionCard
						selected={active}
						tone={opt.risky ? 'warning' : 'primary'}
						class="flex flex-col gap-1.5 p-3.5"
					>
						<div class="flex items-center justify-between gap-2">
							<div class="flex items-center gap-2">
								<input
									type="radio"
									class="radio"
									name="runnerBackend"
									value={opt.id}
									checked={active}
									onchange={() => (backend = opt.id)}
								/>
								<span class="flex items-center gap-1.5 text-sm font-semibold">
									{#if opt.risky}
										<ShieldAlert class="text-warning-500 h-4 w-4" />
									{:else}
										<Container class="h-4 w-4" />
									{/if}
									<span>{opt.label}</span>
								</span>
							</div>
							{#if opt.risky}
								<span class="badge preset-tonal-warning text-[10px]">Caution</span>
							{/if}
						</div>
						<p class="text-surface-600-400 text-xs">{opt.description}</p>
					</OptionCard>
				{/each}
			</div>

			<div class="border-surface-200-800 space-y-3 border-t pt-4">
				<div class="flex items-center gap-2">
					<h3 class="flex items-center gap-1.5 text-sm font-semibold">
						<Globe class="h-4 w-4" />
						<span>Browser Demo Mode</span>
					</h3>
				</div>
				<div class="grid gap-3 sm:grid-cols-2">
					<OptionCard selected={browser === 'default'} class="flex items-center gap-2.5 p-3 text-sm">
						<input
							type="radio"
							class="radio"
							name="browserMode"
							value="default"
							checked={browser === 'default'}
							onchange={() => (browser = 'default')}
						/>
						<span>Default system browser</span>
					</OptionCard>
					<OptionCard selected={browser === 'chromium'} class="flex items-center gap-2.5 p-3 text-sm">
						<input
							type="radio"
							class="radio"
							name="browserMode"
							value="chromium"
							checked={browser === 'chromium'}
							onchange={() => (browser = 'chromium')}
						/>
						<span>Controlled Chromium</span>
					</OptionCard>
				</div>
				{#if browser === 'chromium'}
					<label class="label space-y-1">
						<span class="label-text text-xs font-medium">Custom Chromium binary path (optional)</span>
						<input
							type="text"
							class="input font-mono text-xs"
							placeholder="Auto-detected if left blank"
							bind:value={chromiumPath}
						/>
					</label>
				{/if}
			</div>

			<div class="border-surface-200-800 border-t pt-3">
				<button
					type="button"
					class="text-surface-600-400 hover:text-surface-900-100 flex items-center gap-1.5 text-xs font-medium"
					onclick={() => (showLimits = !showLimits)}
				>
					{#if showLimits}
						<ChevronUp class="h-3.5 w-3.5" />
					{:else}
						<ChevronDown class="h-3.5 w-3.5" />
					{/if}
					<span>Advanced: Resource limits & terminal</span>
				</button>
				{#if showLimits}
					<div class="mt-3 grid gap-3 sm:grid-cols-2">
						<label class="label space-y-1">
							<span class="label-text text-xs">Memory limit</span>
							<input type="text" class="input font-mono text-xs" bind:value={memoryLimit} />
						</label>
						<label class="label space-y-1">
							<span class="label-text text-xs">CPU limit</span>
							<input
								type="number"
								min="0.5"
								step="0.5"
								class="input font-mono text-xs"
								bind:value={cpuLimit}
							/>
						</label>
						<label class="label space-y-1">
							<span class="label-text text-xs">PIDs limit</span>
							<input
								type="number"
								min="16"
								step="16"
								class="input font-mono text-xs"
								bind:value={pidsLimit}
							/>
						</label>
						<label class="label space-y-1">
							<span class="label-text text-xs">Default image (optional)</span>
							<input
								type="text"
								class="input font-mono text-xs"
								placeholder="debian:bookworm-slim"
								bind:value={defaultImage}
							/>
						</label>
						<label class="label space-y-1 sm:col-span-2">
							<span class="label-text text-xs">Preferred terminal binary (optional)</span>
							<input
								type="text"
								class="input font-mono text-xs"
								placeholder="Auto-detected if left blank"
								bind:value={terminal}
							/>
						</label>
					</div>
				{/if}
			</div>
		{/if}
	</StageCard>

	<!-- Stage 2: Bottles Isolation (Linux) -->
	<StageCard
		title="Bottles Isolation (Linux)"
		description="Optional Windows app runner. ASH never selects a default Bottle — pick a dedicated sandboxed Bottle if you review Windows executables."
		badge={bottlesCap?.cli ? `${bottlesCap.cli.mode} detected` : undefined}
		badgeTone="primary"
	>
		{#if loading}
			<div class="space-y-2">
				<div class="placeholder h-12 w-full animate-pulse"></div>
				<div class="placeholder h-12 w-full animate-pulse"></div>
			</div>
		{:else if !bottlesCap?.cli}
			<p class="text-surface-500 text-sm">
				Bottles CLI was not detected on this machine. You can safely skip this section unless you
				plan to run Windows executables via Bottles on Linux.
			</p>
		{:else}
			{#if bottlesCap.bottles.length > 0}
				<div class="grid gap-2.5 sm:grid-cols-2">
					{#each bottlesCap.bottles as b (b.name)}
						{@const active = bottleName.trim() === b.name}
						<OptionCard
							tag="button"
							selected={active}
							onclick={() => (bottleName = active ? '' : b.name)}
							class="flex items-center justify-between gap-2 px-3.5 py-3 text-sm"
						>
							<span class="truncate font-medium">{b.name}</span>
							{#if b.sandboxed === true}
								<span class="badge preset-tonal-success flex items-center gap-1 text-[10px]">
									<Shield class="h-3 w-3" />
									<span>Sandboxed</span>
								</span>
							{:else if b.sandboxed === false}
								<span class="badge preset-tonal-warning flex items-center gap-1 text-[10px]">
									<ShieldAlert class="h-3 w-3" />
									<span>Unsandboxed</span>
								</span>
							{/if}
						</OptionCard>
					{/each}
				</div>
			{/if}

			<label class="label space-y-1">
				<span class="label-text text-xs font-medium">Selected Bottle name (optional)</span>
				<input
					type="text"
					class="input font-mono text-sm"
					placeholder="No default — select above or enter manually"
					bind:value={bottleName}
				/>
			</label>
		{/if}
	</StageCard>

	{#if errorMsg}
		<p class="text-error-500 text-sm">{errorMsg}</p>
	{/if}

	<div class="flex flex-wrap items-center justify-between gap-3 pt-1">
		{#if showSubmitButton && !canSubmit && missingStepsLabel}
			<p class="text-surface-600-400 text-xs">
				Finish required steps to submit: <span class="font-medium">{missingStepsLabel}</span>
			</p>
		{:else}
			<span></span>
		{/if}

		<div class="flex items-center gap-3">
			{#if showSubmitButton && !canSubmit}
				<button
					type="submit"
					formaction={saveAction}
					class="btn preset-tonal-surface"
					disabled={loading || saving}
				>
					Save runner settings
				</button>
			{/if}

			{#if showSubmitButton}
				<button
					type="submit"
					formaction={submitAction}
					class="btn preset-filled-primary-500"
					disabled={!canSubmit || loading || saving}
				>
					{#if saving}
						<LoaderCircle class="h-4 w-4 animate-spin" />
						<span>Submitting...</span>
					{:else}
						<span>{submitLabel}</span>
					{/if}
				</button>
			{:else}
				<button
					type="submit"
					formaction={saveAction}
					class="btn preset-filled-primary-500"
					disabled={loading || saving}
				>
					{#if saving}
						<LoaderCircle class="h-4 w-4 animate-spin" />
						<span>Saving...</span>
					{:else}
						<span>Save</span>
					{/if}
				</button>
			{/if}
		</div>
	</div>
</form>
