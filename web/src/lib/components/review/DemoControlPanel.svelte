<script lang="ts">
	import type { DemoRecipe, DemoState } from '@ash/shared';
	import {
		AlertTriangle,
		CheckCircle2,
		ChevronDown,
		ChevronUp,
		ExternalLink,
		LoaderCircle,
		Play,
		Save,
		Send,
		Square,
		XCircle
	} from '@lucide/svelte';
	import OptionCard from '#lib/components/OptionCard.svelte';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import type { DemoOutcome, ReviewFeedbackState } from '#lib/feedback';

	interface Props {
		demoState: DemoState | null;
		demoNote: string | null;
		recipe: DemoRecipe | null;
		feedback: ReviewFeedbackState;
		canControl: boolean;
		busy: boolean;
		triageRunning?: boolean;
		onLaunch: (overrides: {
			launchMode?: 'browser' | 'terminal' | 'gui' | 'none';
			url?: string;
			command?: string;
			browser?: 'default' | 'chromium';
			sandbox?: 'auto' | 'podman' | 'docker' | 'bottles' | 'host';
			bottleName?: string;
		}) => void;
		onStop: () => void;
		onSaveFeedback: (next: ReviewFeedbackState) => Promise<void>;
		onSendFeedbackToAcp?: (next: ReviewFeedbackState) => Promise<boolean | void>;
	}

	let {
		demoState,
		demoNote,
		recipe,
		feedback,
		canControl,
		busy,
		triageRunning = false,
		onLaunch,
		onStop,
		onSaveFeedback,
		onSendFeedbackToAcp
	}: Props = $props();

	let showOverrides = $state(false);
	let browser = $state<'default' | 'chromium'>('default');
	let sandbox = $state<'auto' | 'podman' | 'docker' | 'bottles' | 'host'>('auto');
	let bottleName = $state('');
	let customUrl = $state('');
	let customCommand = $state('');

	let demoOutcome = $state<DemoOutcome | null>(feedback.demo.outcome ?? null);
	let demoComment = $state(feedback.demo.comment ?? '');
	let savingFeedback = $state(false);
	let sendingToAcp = $state(false);

	const hasDemoFeedback = $derived(Boolean(demoOutcome || demoComment.trim()));

	function buildNextFeedback(): ReviewFeedbackState {
		return {
			...feedback,
			demo: {
				...(demoOutcome ? { outcome: demoOutcome } : {}),
				...(demoComment.trim() ? { comment: demoComment.trim() } : {})
			}
		};
	}

	async function saveDemoFeedback() {
		savingFeedback = true;
		try {
			await onSaveFeedback(buildNextFeedback());
		} finally {
			savingFeedback = false;
		}
	}

	async function sendDemoFeedbackNow() {
		if (!onSendFeedbackToAcp || !canControl || triageRunning || savingFeedback || sendingToAcp || !hasDemoFeedback) {
			return;
		}
		sendingToAcp = true;
		try {
			await onSendFeedbackToAcp(buildNextFeedback());
		} finally {
			sendingToAcp = false;
		}
	}

	const isRunning = $derived(
		demoState?.status === 'running' || demoState?.status === 'preparing'
	);

	function handleLaunchClick() {
		onLaunch({
			...(showOverrides ? { browser, sandbox } : {}),
			...(showOverrides && bottleName.trim() ? { bottleName: bottleName.trim() } : {}),
			...(showOverrides && customUrl.trim() ? { url: customUrl.trim() } : {}),
			...(showOverrides && customCommand.trim() ? { command: customCommand.trim() } : {})
		});
	}
</script>

<div class="space-y-6">
	<StageCard
		title="Demo Runtime"
		description="Launch or stop the project demo directly on your local machine through your daemon."
	>
		<div class="flex flex-wrap items-center justify-between gap-4">
			<div class="space-y-1">
				<div class="flex items-center gap-2">
					<span
						class="h-2.5 w-2.5 rounded-full {isRunning
							? 'bg-success-500'
							: demoState?.status === 'error'
								? 'bg-error-500'
								: 'bg-surface-400-600'}"
					></span>
					<span class="text-sm font-semibold capitalize">
						{demoState?.status ?? 'idle'}
					</span>
				</div>
				{#if demoState?.url}
					<a
						href={demoState.url}
						target="_blank"
						rel="noreferrer"
						class="text-primary-500 inline-flex items-center gap-1 text-xs hover:underline"
					>
						<span>{demoState.url}</span>
						<ExternalLink class="h-3 w-3" />
					</a>
				{/if}
				{#if demoState?.lastError}
					<p class="text-error-500 text-xs">{demoState.lastError}</p>
				{/if}
				{#if demoNote}
					<p class="text-surface-500 text-xs">{demoNote}</p>
				{/if}
			</div>

			<div class="flex items-center gap-2">
				{#if isRunning}
					<button
						type="button"
						class="btn preset-filled-error-500"
						disabled={!canControl || busy}
						onclick={onStop}
					>
						{#if busy}
							<LoaderCircle class="h-4 w-4 animate-spin" />
						{:else}
							<Square class="h-4 w-4" />
						{/if}
						<span>Stop Demo</span>
					</button>
				{:else}
					<button
						type="button"
						class="btn preset-filled-primary-500"
						disabled={!canControl || busy}
						onclick={handleLaunchClick}
					>
						{#if busy}
							<LoaderCircle class="h-4 w-4 animate-spin" />
						{:else}
							<Play class="h-4 w-4" />
						{/if}
						<span>Launch Demo</span>
					</button>
				{/if}
			</div>
		</div>

		<div class="border-surface-200-800 border-t pt-3">
			<button
				type="button"
				class="text-surface-600-400 hover:text-surface-900-100 flex items-center gap-1.5 text-xs font-medium"
				onclick={() => (showOverrides = !showOverrides)}
			>
				{#if showOverrides}
					<ChevronUp class="h-3.5 w-3.5" />
				{:else}
					<ChevronDown class="h-3.5 w-3.5" />
				{/if}
				<span>Launch overrides</span>
			</button>
			{#if showOverrides}
				<div class="mt-3 grid gap-3 sm:grid-cols-2">
					<label class="label space-y-1">
						<span class="label-text text-xs">Browser mode</span>
						<select class="select text-sm" bind:value={browser}>
							<option value="default">Default system browser</option>
							<option value="chromium">Controlled Chromium</option>
						</select>
					</label>
					<label class="label space-y-1">
						<span class="label-text text-xs">Sandbox backend</span>
						<select class="select text-sm" bind:value={sandbox}>
							<option value="auto">Auto</option>
							<option value="podman">Podman</option>
							<option value="docker">Docker</option>
							<option value="bottles">Bottles</option>
							<option value="host">Host (unsandboxed)</option>
						</select>
					</label>
					<label class="label space-y-1">
						<span class="label-text text-xs">Bottle name (optional)</span>
						<input
							type="text"
							class="input font-mono text-xs"
							placeholder="No default"
							bind:value={bottleName}
						/>
					</label>
					<label class="label space-y-1">
						<span class="label-text text-xs">Custom URL (optional)</span>
						<input
							type="url"
							class="input font-mono text-xs"
							placeholder="https://..."
							bind:value={customUrl}
						/>
					</label>
					<label class="label space-y-1 sm:col-span-2">
						<span class="label-text text-xs">Custom command (optional)</span>
						<input
							type="text"
							class="input font-mono text-xs"
							placeholder="Overrides detected recipe command"
							bind:value={customCommand}
						/>
					</label>
				</div>
			{/if}
		</div>
	</StageCard>

	<StageCard title="Detected Demo Recipe">
		{#if !recipe}
			<p class="text-surface-500 text-sm">
				No demo recipe detected yet. Run checks or triage first, or provide launch overrides above.
			</p>
		{:else}
			<div class="space-y-3 text-xs">
				<div class="flex flex-wrap gap-2">
					<span class="badge preset-tonal-surface">{recipe.kind}</span>
					<span class="badge preset-tonal-surface">Source: {recipe.source}</span>
					{#if recipe.launchMode}
						<span class="badge preset-tonal-surface">Mode: {recipe.launchMode}</span>
					{/if}
					{#if recipe.confidence}
						<span class="badge preset-tonal-surface">Confidence: {recipe.confidence}</span>
					{/if}
				</div>

				{#if recipe.url}
					<div>
						<div class="text-surface-500 mb-0.5">URL</div>
						<a
							href={recipe.url}
							target="_blank"
							rel="noreferrer"
							class="text-primary-500 break-all hover:underline"
						>
							{recipe.url}
						</a>
					</div>
				{/if}
				{#if recipe.startCmd}
					<div>
						<div class="text-surface-500 mb-0.5">Start command</div>
						<pre class="bg-surface-950 text-surface-100 overflow-x-auto rounded-md p-2 font-mono">{recipe.startCmd}</pre>
					</div>
				{/if}
				{#if recipe.notes && recipe.notes.length > 0}
					<div>
						<div class="text-surface-500 mb-1">Notes</div>
						<ul class="text-surface-700-300 list-disc space-y-0.5 pl-4">
							{#each recipe.notes as n, i (i)}
								<li>{n}</li>
							{/each}
						</ul>
					</div>
				{/if}
			</div>
		{/if}
	</StageCard>

	<StageCard
		title="Demo Feedback"
		description="Record how the demo ran. Save for later or send straight to ACP to re-triage."
	>
		<div class="space-y-4">
			<div class="grid gap-3 sm:grid-cols-3">
				<OptionCard
					tag="button"
					selected={demoOutcome === 'works'}
					onclick={() => (demoOutcome = demoOutcome === 'works' ? null : 'works')}
					class="flex items-center gap-2 p-3 text-sm font-medium"
				>
					<CheckCircle2 class="text-success-500 h-4 w-4 shrink-0" />
					<span>Works</span>
				</OptionCard>
				<OptionCard
					tag="button"
					selected={demoOutcome === 'mostly_works'}
					tone="warning"
					onclick={() => (demoOutcome = demoOutcome === 'mostly_works' ? null : 'mostly_works')}
					class="flex items-center gap-2 p-3 text-sm font-medium"
				>
					<AlertTriangle class="text-warning-500 h-4 w-4 shrink-0" />
					<span>Mostly works</span>
				</OptionCard>
				<OptionCard
					tag="button"
					selected={demoOutcome === 'broken'}
					onclick={() => (demoOutcome = demoOutcome === 'broken' ? null : 'broken')}
					class="flex items-center gap-2 p-3 text-sm font-medium"
				>
					<XCircle class="text-error-500 h-4 w-4 shrink-0" />
					<span>Broken</span>
				</OptionCard>
			</div>

			<label class="label space-y-1.5">
				<span class="label-text text-sm font-medium">Notes on how the demo went</span>
				<textarea
					rows="3"
					class="textarea text-sm"
					placeholder="Describe what worked, bugs encountered, missing instructions, or unexpected behavior..."
					bind:value={demoComment}
				></textarea>
			</label>

			<div class="flex flex-wrap justify-end gap-2">
				<button
					type="button"
					class="btn btn-sm preset-tonal-surface"
					disabled={savingFeedback || sendingToAcp}
					onclick={() => void saveDemoFeedback()}
				>
					{#if savingFeedback}
						<LoaderCircle class="h-3.5 w-3.5 animate-spin" />
						<span>Saving...</span>
					{:else}
						<Save class="h-3.5 w-3.5" />
						<span>Save for later</span>
					{/if}
				</button>
				<button
					type="button"
					class="btn btn-sm preset-filled-primary-500"
					disabled={!canControl ||
						!onSendFeedbackToAcp ||
						triageRunning ||
						savingFeedback ||
						sendingToAcp ||
						!hasDemoFeedback}
					title={!canControl
						? 'Connect your local daemon to send feedback to ACP'
						: !hasDemoFeedback
							? 'Pick a demo outcome or add a note first'
							: 'Save demo feedback and re-triage with ACP now'}
					onclick={() => void sendDemoFeedbackNow()}
				>
					{#if sendingToAcp || triageRunning}
						<LoaderCircle class="h-3.5 w-3.5 animate-spin" />
						<span>{sendingToAcp ? 'Sending...' : 'Running...'}</span>
					{:else}
						<Send class="h-3.5 w-3.5" />
						<span>Send to ACP</span>
					{/if}
				</button>
			</div>
		</div>
	</StageCard>
</div>
