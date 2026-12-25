<script lang="ts">
	import { DEFAULT_DAEMON_PORT } from '@ash/shared';
	import { LoaderCircle, Plus, RefreshCw, Unplug } from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import SecretInput from '#lib/components/SecretInput.svelte';
	import {
		DaemonClientError,
		getDaemonStatus,
		normalizeLoopbackUrl
	} from '#lib/daemon-client';
	import { submitEnhancedAction } from '#lib/forms';
	import { toaster } from '#lib/toaster';

	interface ConnectedDaemonInfo {
		daemonId: string;
		daemonUrl: string;
		enrolledCount: number;
	}

	interface Props {
		connectedDaemon: ConnectedDaemonInfo | null;
		connecting: boolean;
		refreshing?: boolean;
		hasRegisteredDaemons: boolean;
		hasSavedLinks: boolean;
		connectAction?: string;
		onRetry: () => void;
		onRefresh: () => void;
		onConnected?: () => void;
	}

	let {
		connectedDaemon,
		connecting,
		refreshing = false,
		hasRegisteredDaemons,
		hasSavedLinks,
		connectAction = '?/connectDaemon',
		onRetry,
		onRefresh,
		onConnected
	}: Props = $props();

	let showConnectForm = $state(false);
	let portInput = $state(String(DEFAULT_DAEMON_PORT));
	let tokenInput = $state('');
	let saving = $state(false);
	let formError = $state<string | null>(null);

	async function handleConnectSubmit(actionUrl: URL) {
		formError = null;
		const token = tokenInput.trim();
		if (!token) {
			formError = 'Enter your local daemon bearer token.';
			return;
		}
		let baseUrl: string;
		try {
			baseUrl = normalizeLoopbackUrl(portInput || String(DEFAULT_DAEMON_PORT));
		} catch (err) {
			formError = err instanceof Error ? err.message : String(err);
			return;
		}

		saving = true;
		try {
			const status = await getDaemonStatus(baseUrl, token, AbortSignal.timeout(4000));
			if (!status.daemonId) {
				throw new Error(
					'This daemon is running, but is not paired with a coordinator yet. Complete onboarding first.'
				);
			}

			const safeData = new FormData();
			safeData.set('daemonId', status.daemonId);
			safeData.set('daemonUrl', baseUrl);
			safeData.set('daemonToken', token);

			const res = await submitEnhancedAction(actionUrl, safeData);
			if (res.type === 'failure') {
				formError = String(res.data?.error ?? 'Could not save daemon connection.');
				return;
			}
			tokenInput = '';
			showConnectForm = false;
			toaster.success({
				title: 'Local daemon connected',
				description: `Connected to ${status.daemonId}.`
			});
			onConnected?.();
		} catch (err) {
			const msg =
				err instanceof DaemonClientError
					? err.message
					: err instanceof Error
						? err.message
						: String(err);
			formError = msg;
		} finally {
			saving = false;
		}
	}
</script>

{#if connectedDaemon}
	<div
		class="border-surface-200-800 bg-surface-100-900/60 flex flex-wrap items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-sm"
	>
		<div class="flex flex-wrap items-center gap-2.5">
			<span class="bg-success-500 h-2 w-2 rounded-full"></span>
			<span class="font-mono text-xs font-medium">{connectedDaemon.daemonId}</span>
			<span class="text-surface-500 text-xs">
				{connectedDaemon.enrolledCount} enrolled program{connectedDaemon.enrolledCount === 1
					? ''
					: 's'}
			</span>
		</div>
		<button
			type="button"
			class="btn btn-sm preset-tonal-surface"
			onclick={onRefresh}
			disabled={refreshing}
		>
			<RefreshCw class="h-3.5 w-3.5 {refreshing ? 'animate-spin' : ''}" />
			<span>{refreshing ? 'Refreshing...' : 'Refresh'}</span>
		</button>
	</div>
{:else if connecting}
	<div
		class="border-surface-200-800 bg-surface-100-900/60 flex items-center gap-2.5 rounded-lg border px-4 py-2.5 text-xs text-surface-500"
	>
		<LoaderCircle class="h-3.5 w-3.5 animate-spin" />
		<span>Connecting to your local daemon...</span>
	</div>
{:else}
	<div
		class="card border-surface-200-800 bg-surface-100-900/60 space-y-4 border p-4"
	>
		<div class="flex flex-wrap items-center justify-between gap-3">
			<div class="flex items-start gap-2.5">
				<Unplug class="text-surface-500 mt-0.5 h-4 w-4 shrink-0" />
				<div class="space-y-0.5">
					<div class="text-sm font-medium">Local daemon offline</div>
					<p class="text-surface-500 text-xs">
						Showing cached ASH triage state. Start <span class="font-mono">ash daemon</span> to load
						live Ari queue and holds.
					</p>
				</div>
			</div>

			<div class="flex flex-wrap items-center gap-2">
				{#if !hasRegisteredDaemons}
					<a href="/daemons/new" class="btn btn-sm preset-filled-primary-500">
						<Plus class="h-3.5 w-3.5" />
						<span>Add daemon</span>
					</a>
				{:else if !hasSavedLinks}
					<button
						type="button"
						class="btn btn-sm preset-filled-primary-500"
						onclick={() => (showConnectForm = !showConnectForm)}
					>
						{showConnectForm ? 'Hide form' : 'Connect local daemon'}
					</button>
				{/if}
				<button type="button" class="btn btn-sm preset-tonal-surface" onclick={onRetry}>
					<RefreshCw class="h-3.5 w-3.5" />
					<span>Retry</span>
				</button>
			</div>
		</div>

		{#if showConnectForm}
			<form
				method="POST"
				action={connectAction}
				class="border-surface-200-800 space-y-3 border-t pt-4"
				use:enhance={({ action, cancel }) => {
					cancel();
					void handleConnectSubmit(action);
				}}
			>
				<div class="grid gap-3 sm:grid-cols-[10rem_1fr]">
					<label class="label space-y-1.5">
						<span class="label-text text-sm font-medium">Port</span>
						<input
							type="text"
							inputmode="numeric"
							class="input h-10 font-mono text-sm"
							bind:value={portInput}
						/>
					</label>
					<SecretInput
						label="Daemon token"
						labelHint="from ash daemon token"
						placeholder="ash_dm_..."
						bind:value={tokenInput}
					/>
				</div>
				{#if formError}
					<p class="text-error-500 text-xs">{formError}</p>
				{/if}
				<div class="flex justify-end">
					<button type="submit" class="btn btn-sm preset-filled-primary-500" disabled={saving}>
						{#if saving}
							<LoaderCircle class="h-3.5 w-3.5 animate-spin" />
							<span>Connecting...</span>
						{:else}
							<span>Save & connect</span>
						{/if}
					</button>
				</div>
			</form>
		{/if}
	</div>
{/if}
