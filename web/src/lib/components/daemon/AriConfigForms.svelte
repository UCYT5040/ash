<script lang="ts">
	import { onMount } from 'svelte';
	import {
		ArrowRight,
		ChevronDown,
		ChevronUp,
		LoaderCircle,
		RefreshCw
	} from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import OptionCard from '#lib/components/OptionCard.svelte';
	import SecretInput from '#lib/components/SecretInput.svelte';
	import {
		DaemonClientError,
		getAriPrograms,
		getDaemonConfig,
		patchDaemonConfig,
		saveAriSecret,
		type AriProgramSummary
	} from '#lib/daemon-client';
	import { submitEnhancedAction } from '#lib/forms';
	import { toaster } from '#lib/toaster';
	import StageCard from './StageCard.svelte';

	interface Props {
		daemonUrl: string;
		daemonToken: string;
		verifyAction?: string;
		saveAction?: string;
		submitLabel?: string;
		showNextIcon?: boolean;
		initialCookieConfigured?: boolean;
		initialAriBaseUrl?: string;
		initialEnrolledPrograms?: string[];
		initialDefaultProgram?: string;
		initialConcurrency?: number;
		initialBackgroundMode?: 'triage' | 'checks';
	}

	let {
		daemonUrl,
		daemonToken,
		verifyAction = '?/verifyAri',
		saveAction = '?/savePrograms',
		submitLabel = 'Next',
		showNextIcon = true,
		initialCookieConfigured = false,
		initialAriBaseUrl = 'https://ari.hackclub.com',
		initialEnrolledPrograms = [],
		initialDefaultProgram = '',
		initialConcurrency = 0,
		initialBackgroundMode = 'triage'
	}: Props = $props();

	let loadingInitial = $state(true);
	let loadingPrograms = $state(false);
	let verifying = $state(false);
	let saving = $state(false);

	let cookieInput = $state('');
	let showAdvanced = $state(false);
	let ariBaseUrl = $state(initialAriBaseUrl);
	let cookieConfigured = $state(initialCookieConfigured);

	let programs = $state<AriProgramSummary[]>([]);
	let programsLoaded = $state(false);
	let selectedPrograms = $state<string[]>([...initialEnrolledPrograms]);
	let defaultProgram = $state(initialDefaultProgram);
	let concurrency = $state(initialConcurrency);
	let backgroundMode = $state<'triage' | 'checks'>(initialBackgroundMode);

	let stage1Error = $state<string | null>(null);
	let stage2Error = $state<string | null>(null);

	function errorText(err: unknown): string {
		if (err instanceof DaemonClientError) return err.message;
		return err instanceof Error ? err.message : String(err);
	}

	async function loadProgramsFromDaemon() {
		loadingPrograms = true;
		stage2Error = null;
		try {
			const res = await getAriPrograms(daemonUrl, daemonToken);
			programs = res.programs;
			programsLoaded = true;
			const validIds = new Set(res.programs.map((p) => p.id));
			if (selectedPrograms.length === 0 && res.enrolledPrograms.length > 0) {
				selectedPrograms = res.enrolledPrograms.filter((slug) => validIds.has(slug));
			}
			if (defaultProgram && !validIds.has(defaultProgram)) {
				defaultProgram = '';
			}
		} catch (err) {
			stage2Error = errorText(err);
			programsLoaded = false;
		} finally {
			loadingPrograms = false;
		}
	}

	onMount(async () => {
		try {
			const cfg = await getDaemonConfig(daemonUrl, daemonToken);
			ariBaseUrl = cfg.resolved.ariBaseUrl || initialAriBaseUrl;
			cookieConfigured = cfg.secrets.ari.configured;
			if (cfg.resolved.daemon.enrolledPrograms.length > 0) {
				selectedPrograms = [...cfg.resolved.daemon.enrolledPrograms];
			}
			if (cfg.config.defaultProgram) {
				defaultProgram = cfg.config.defaultProgram;
			}
			concurrency = cfg.resolved.daemon.backgroundTriageConcurrency;
			backgroundMode = cfg.resolved.daemon.backgroundMode ?? 'triage';

			if (cookieConfigured) {
				await loadProgramsFromDaemon();
			}
		} catch (err) {
			stage1Error = errorText(err);
		} finally {
			loadingInitial = false;
		}
	});

	function toggleProgram(id: string) {
		if (selectedPrograms.includes(id)) {
			selectedPrograms = selectedPrograms.filter((p) => p !== id);
			if (defaultProgram === id) defaultProgram = '';
		} else {
			selectedPrograms = [...selectedPrograms, id];
		}
	}

	async function handleVerifySubmit(actionUrl: URL) {
		stage1Error = null;
		verifying = true;
		try {
			const trimmedBase = ariBaseUrl.trim();
			if (trimmedBase) {
				await patchDaemonConfig(daemonUrl, daemonToken, { ariBaseUrl: trimmedBase });
			}

			const trimmedCookie = cookieInput.trim();
			if (trimmedCookie) {
				await saveAriSecret(daemonUrl, daemonToken, trimmedCookie, true);
				cookieConfigured = true;
				cookieInput = '';
			} else if (!cookieConfigured) {
				throw new Error('Paste your Ari session cookie to connect.');
			}

			await loadProgramsFromDaemon();
			if (!programsLoaded) {
				throw new Error(stage2Error ?? 'Could not load programs from Ari.');
			}

			// Send only non-secret status metadata to SvelteKit.
			const safeData = new FormData();
			safeData.set('cookieConfigured', 'true');
			safeData.set('ariBaseUrl', trimmedBase || 'https://ari.hackclub.com');
			safeData.set(
				'programNamesJson',
				JSON.stringify(Object.fromEntries(programs.map((p) => [p.id, p.name])))
			);
			const res = await submitEnhancedAction(actionUrl, safeData);
			if (res.type === 'failure') {
				stage1Error = String(res.data?.error ?? 'Could not update onboarding state.');
			} else {
				toaster.success({
					title: 'Ari connected',
					description: `Loaded ${programs.length} assigned program${programs.length === 1 ? '' : 's'}.`
				});
			}
		} catch (err) {
			const msg = errorText(err);
			stage1Error = msg;
			toaster.error({ title: 'Ari verification failed', description: msg });
		} finally {
			verifying = false;
		}
	}

	async function handleSaveProgramsSubmit(actionUrl: URL) {
		stage2Error = null;
		if (!programsLoaded) {
			stage2Error = 'Connect and verify your Ari session first.';
			return;
		}
		saving = true;
		try {
			const normalizedConcurrency = Math.min(8, Math.max(0, Math.round(Number(concurrency) || 0)));
			await patchDaemonConfig(daemonUrl, daemonToken, {
				defaultProgram: defaultProgram.trim() || null,
				daemon: {
					enrolledPrograms: selectedPrograms,
					backgroundTriageConcurrency: normalizedConcurrency,
					backgroundMode
				}
			});

			const safeData = new FormData();
			safeData.set('ariBaseUrl', ariBaseUrl.trim() || 'https://ari.hackclub.com');
			safeData.set('enrolledProgramsJson', JSON.stringify(selectedPrograms));
			safeData.set(
				'programNamesJson',
				JSON.stringify(Object.fromEntries(programs.map((p) => [p.id, p.name])))
			);
			safeData.set('defaultProgram', defaultProgram.trim());
			safeData.set('backgroundTriageConcurrency', String(normalizedConcurrency));

			const res = await submitEnhancedAction(actionUrl, safeData);
			if (res.type === 'failure') {
				stage2Error = String(res.data?.error ?? 'Could not save program selection.');
			}
		} catch (err) {
			const msg = errorText(err);
			stage2Error = msg;
			toaster.error({ title: 'Could not save programs', description: msg });
		} finally {
			saving = false;
		}
	}
</script>

<div class="space-y-6">
	<!-- Form 1: Connect Ari Session -->
	<form
		method="POST"
		action={verifyAction}
		use:enhance={({ action, cancel }) => {
			cancel();
			void handleVerifySubmit(action);
		}}
	>
		<StageCard
			title="Connect Ari Session"
			description="Your session cookie is sent directly from your browser to your local daemon and stored in your OS keychain — it is never sent to this web server."
		>
			{#if loadingInitial}
				<div class="space-y-3">
					<div class="placeholder h-10 w-full animate-pulse"></div>
					<div class="placeholder h-4 w-48 animate-pulse"></div>
				</div>
			{:else}
				<SecretInput
					label="Ari session cookie"
					labelHint={cookieConfigured ? 'optional replacement' : undefined}
					placeholder={cookieConfigured
						? 'Leave blank to keep existing cookie'
						: 'ari_session=...'}
					savedBanner={cookieConfigured
						? 'An Ari session cookie is already saved on your local daemon. Paste a new one to replace it, or verify the existing cookie.'
						: undefined}
					bind:value={cookieInput}
				/>
				<p class="text-surface-500 text-xs">
					Copy the full <code>ari_session=&lt;value&gt;</code> cookie from DevTools → Application/Storage → Cookies on <code>ari.hackclub.com</code>.
				</p>

				<div class="pt-1">
					<button
						type="button"
						class="text-surface-600-400 hover:text-surface-900-100 flex items-center gap-1.5 text-xs font-medium"
						onclick={() => (showAdvanced = !showAdvanced)}
					>
						{#if showAdvanced}
							<ChevronUp class="h-3.5 w-3.5" />
						{:else}
							<ChevronDown class="h-3.5 w-3.5" />
						{/if}
						<span>Advanced: Ari base URL</span>
					</button>
					{#if showAdvanced}
						<label class="label mt-2 space-y-1">
							<span class="label-text text-xs font-medium">Ari Base URL</span>
							<input
								type="url"
								class="input text-sm"
								placeholder="https://ari.hackclub.com"
								bind:value={ariBaseUrl}
							/>
						</label>
					{/if}
				</div>

				{#if stage1Error}
					<p class="text-error-500 text-sm">{stage1Error}</p>
				{/if}

				<div class="flex flex-wrap items-center justify-end gap-3 pt-1">
					{#if cookieConfigured && programsLoaded}
						<button
							type="button"
							class="btn preset-tonal-surface"
							onclick={() => void loadProgramsFromDaemon()}
							disabled={loadingPrograms}
						>
							<RefreshCw class="h-4 w-4 {loadingPrograms ? 'animate-spin' : ''}" />
							<span>Reload programs</span>
						</button>
					{/if}
					<button
						type="submit"
						class="btn preset-filled-primary-500"
						disabled={verifying || (!cookieConfigured && !cookieInput.trim())}
					>
						{#if verifying}
							<LoaderCircle class="h-4 w-4 animate-spin" />
							<span>Verifying...</span>
						{:else}
							<span>{cookieConfigured && !cookieInput.trim() ? 'Verify existing cookie' : 'Verify & load programs'}</span>
						{/if}
					</button>
				</div>
			{/if}
		</StageCard>
	</form>

	<!-- Form 2: Enroll Programs & Background Triage -->
	<form
		method="POST"
		action={saveAction}
		use:enhance={({ action, cancel }) => {
			cancel();
			void handleSaveProgramsSubmit(action);
		}}
	>
		<StageCard
			title="Enroll Programs & Background Triage"
			description="Choose which Ari programs this daemon works with and set triage limits."
		>
			{#if !programsLoaded || loadingPrograms}
				<p class="text-surface-500 text-xs">
					{loadingPrograms
						? 'Loading your assigned programs from Ari...'
						: 'Verify your Ari session above to load your assigned programs.'}
				</p>
				<div class="grid gap-3 sm:grid-cols-2">
					{#each [1, 2, 3, 4] as n (n)}
						<div
							class="border-surface-200-800 flex items-center gap-3 rounded-lg border p-3.5"
						>
							<div
								class="placeholder-circle h-9 w-9 shrink-0 {loadingPrograms ? 'animate-pulse' : ''}"
							></div>
							<div class="min-w-0 flex-1 space-y-2">
								<div
									class="placeholder h-3.5 w-3/4 {loadingPrograms ? 'animate-pulse' : ''}"
								></div>
								<div
									class="placeholder h-3 w-1/2 {loadingPrograms ? 'animate-pulse' : ''}"
								></div>
							</div>
						</div>
					{/each}
				</div>
				<div class="border-surface-200-800 space-y-2 border-t pt-4">
					<div class="placeholder h-4 w-48 {loadingPrograms ? 'animate-pulse' : ''}"></div>
					<div class="placeholder h-9 w-full max-w-xs {loadingPrograms ? 'animate-pulse' : ''}"></div>
				</div>
			{:else}
				{#if programs.length === 0}
					<p class="text-surface-500 text-sm">
						No assigned programs were returned for your Ari account. You can still continue and
						configure programs later.
					</p>
				{:else}
					<div class="grid gap-3 sm:grid-cols-2">
						{#each programs as prog (prog.id)}
							{@const checked = selectedPrograms.includes(prog.id)}
							<OptionCard selected={checked} class="flex items-center gap-3 p-3.5">
								<input
									type="checkbox"
									class="checkbox"
									checked={checked}
									onchange={() => toggleProgram(prog.id)}
								/>
								{#if prog.iconUrl}
									<img
										src={prog.iconUrl}
										alt=""
										class="h-8 w-8 shrink-0 rounded-md object-cover"
									/>
								{/if}
								<div class="min-w-0 flex-1">
									<div class="truncate text-sm font-medium">{prog.name}</div>
									<div class="text-surface-500 flex items-center gap-2 text-xs">
										<span class="truncate font-mono">{prog.id}</span>
										{#if typeof prog.pending === 'number'}
											<span>· {prog.pending} pending</span>
										{/if}
									</div>
								</div>
							</OptionCard>
						{/each}
					</div>
				{/if}

				<div class="border-surface-200-800 grid gap-4 border-t pt-4 sm:grid-cols-2">
					<label class="label space-y-1.5">
						<span class="label-text text-sm font-medium">Default CLI program</span>
						<select class="select text-sm" bind:value={defaultProgram}>
							<option value="">None (ask per command)</option>
							{#each programs as prog (prog.id)}
								<option value={prog.id}>{prog.name} ({prog.id})</option>
							{/each}
						</select>
					</label>

					<div class="space-y-4">
						<label class="label space-y-1.5">
							<div class="flex items-center justify-between">
								<span class="label-text text-sm font-medium">Background concurrency</span>
								<span class="badge preset-tonal-surface text-xs">
									{concurrency === 0 ? 'Manual only' : `${concurrency} parallel`}
								</span>
							</div>
							<input
								type="range"
								min="0"
								max="8"
								step="1"
								class="range w-full"
								bind:value={concurrency}
							/>
							<p class="text-surface-500 text-xs">
								Defaults to 0 (manual only). Increase to automatically process enrolled programs in
								the background.
							</p>
						</label>

						<label class="label space-y-1.5">
							<span class="label-text text-sm font-medium">Background mode</span>
							<select class="select text-sm" bind:value={backgroundMode}>
								<option value="triage">Full triage (Static checks + ACP)</option>
								<option value="checks">Static checks only (no ACP)</option>
							</select>
							<p class="text-surface-500 text-xs">
								Static checks only runs automated checks (including Gemini Decisions) without
								starting ACP agent sessions.
							</p>
						</label>
					</div>
				</div>
			{/if}

			{#if stage2Error}
				<p class="text-error-500 text-sm">{stage2Error}</p>
			{/if}

			<div class="flex items-center justify-end gap-3 pt-2">
				{#if programsLoaded && !loadingPrograms}
					<span class="text-surface-500 text-xs">{selectedPrograms.length} selected</span>
				{/if}
				<button
					type="submit"
					class="btn preset-filled-primary-500"
					disabled={!programsLoaded || saving}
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
