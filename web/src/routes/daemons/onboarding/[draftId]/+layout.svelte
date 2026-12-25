<script lang="ts">
	import {
		Bot,
		CheckCircle2,
		Container,
		KeyRound,
		Link2,
		Lock,
		Sparkles
	} from '@lucide/svelte';
	import { Navigation } from '@skeletonlabs/skeleton-svelte';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import SidebarShell from '#lib/components/SidebarShell.svelte';
	import { disconnectDaemonCoordinator } from '#lib/daemon-client';
	import { submitEnhancedAction } from '#lib/forms';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const draft = $derived(data.draft);
	const basePath = $derived(`/daemons/onboarding/${draft.draftId}`);
	const unlocked = $derived(draft.steps.pair.completed);

	const steps = $derived([
		{
			id: 'pair',
			label: 'Pair Daemon',
			href: `${basePath}/pair`,
			icon: Link2,
			completed: draft.steps.pair.completed,
			optional: false,
			locked: false
		},
		{
			id: 'ari',
			label: 'Ari & Programs',
			href: `${basePath}/ari`,
			icon: KeyRound,
			completed: draft.steps.ari.completed,
			optional: false,
			locked: !unlocked
		},
		{
			id: 'acp',
			label: 'ACP Agent',
			href: `${basePath}/acp`,
			icon: Bot,
			completed: draft.steps.acp.completed,
			optional: false,
			locked: !unlocked
		},
		{
			id: 'decisions',
			label: 'Decisions AI',
			href: `${basePath}/decisions`,
			icon: Sparkles,
			completed: draft.steps.decisions.completed,
			optional: true,
			locked: !unlocked
		},
		{
			id: 'runner',
			label: 'Runner & Sandbox',
			href: `${basePath}/runner`,
			icon: Container,
			completed: draft.steps.runner.completed,
			optional: true,
			locked: !unlocked
		}
	]);

	const progressPct = $derived(Math.round((data.completedCount / 5) * 100));

	let canceling = $state(false);
	let submitting = $state(false);

	async function handleCancel(actionUrl: URL) {
		canceling = true;
		try {
			if (draft.steps.pair.completed && draft.daemonToken) {
				await disconnectDaemonCoordinator(draft.daemonUrl, draft.daemonToken);
			}
			await submitEnhancedAction(actionUrl, new FormData());
		} finally {
			canceling = false;
		}
	}
</script>

<SidebarShell sidebarWidthClass="w-72" mainMaxWidthClass="max-w-3xl">
	{#snippet header()}
		<div class="space-y-1 px-2">
			<div class="text-surface-500 text-[11px] font-semibold tracking-wider uppercase">
				Daemon Setup
			</div>
			<h2 class="text-base font-bold tracking-tight">Add Daemon</h2>
			{#if draft.daemonId}
				<div class="pt-1">
					<span class="badge preset-tonal-surface max-w-full truncate font-mono text-[11px]">
						{draft.daemonId}
					</span>
				</div>
			{/if}
		</div>
	{/snippet}

	{#snippet nav()}
		<Navigation.Menu class="flex flex-col gap-1">
			{#each steps as step (step.id)}
				{@const Icon = step.icon}
				{@const active = page.url.pathname === step.href}
				{#if step.locked}
					<div
						class="text-surface-500 flex cursor-not-allowed items-center justify-between gap-2 rounded-lg px-3 py-2.5 text-sm opacity-60"
						aria-disabled="true"
						title="Complete Pair Daemon first"
					>
						<div class="flex min-w-0 items-center gap-2.5">
							<Icon class="h-4 w-4 shrink-0" />
							<span class="truncate">{step.label}</span>
						</div>
						<Lock class="h-3.5 w-3.5 shrink-0" />
					</div>
				{:else}
					<Navigation.TriggerAnchor
						href={step.href}
						class="w-full justify-between gap-2 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors {active
							? 'preset-filled-primary-500'
							: 'text-surface-700-300 hover:bg-surface-200-800/60'}"
					>
						<div class="flex min-w-0 items-center gap-2.5">
							<Icon class="h-4 w-4 shrink-0" />
							<Navigation.TriggerText class="truncate">{step.label}</Navigation.TriggerText>
						</div>
						<div class="flex shrink-0 items-center gap-1.5">
							{#if step.optional && !step.completed}
								<span
									class="text-[10px] font-normal {active ? 'opacity-80' : 'text-surface-500'}"
								>
									Optional
								</span>
							{/if}
							{#if step.completed}
								<CheckCircle2
									class="h-4 w-4 shrink-0 {active ? 'text-white' : 'text-success-500'}"
								/>
							{/if}
						</div>
					</Navigation.TriggerAnchor>
				{/if}
			{/each}
		</Navigation.Menu>
	{/snippet}

	{#snippet footer()}
		<div class="space-y-4">
			<div class="space-y-1.5 px-1">
				<div class="text-surface-600-400 flex items-center justify-between text-xs">
					<span>Progress</span>
					<span>{data.completedCount} / 5</span>
				</div>
				<div class="bg-surface-200-800 h-1.5 w-full overflow-hidden rounded-full">
					<div
						class="bg-primary-500 h-full rounded-full transition-all duration-300"
						style="width: {progressPct}%"
					></div>
				</div>
			</div>

			{#if !draft.canSubmit && data.missingRequiredSteps.length > 0}
				<p class="text-surface-500 px-1 text-[11px] leading-snug">
					Complete {data.missingRequiredSteps.join(', ')}.
				</p>
			{/if}

			<div class="flex flex-col gap-3">
				<form
					method="POST"
					action="{basePath}?/submit"
					use:enhance={() => {
						submitting = true;
						return async ({ update }) => {
							await update();
							submitting = false;
						};
					}}
				>
					<button
						type="submit"
						class="btn w-full text-sm {draft.canSubmit
							? 'preset-filled-primary-500'
							: 'preset-tonal-surface opacity-50'}"
						disabled={!draft.canSubmit || canceling || submitting}
					>
						{submitting ? 'Submitting...' : 'Submit'}
					</button>
				</form>

				<form
					method="POST"
					action="{basePath}?/cancel"
					use:enhance={({ action, cancel }) => {
						cancel();
						void handleCancel(action);
					}}
				>
					<button
						type="submit"
						class="btn preset-tonal-surface w-full text-sm"
						disabled={canceling || submitting}
					>
						{canceling ? 'Canceling...' : 'Cancel'}
					</button>
				</form>
			</div>
		</div>
	{/snippet}

	{@render children()}
</SidebarShell>
