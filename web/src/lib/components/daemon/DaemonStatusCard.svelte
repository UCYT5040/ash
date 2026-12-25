<script lang="ts">
	import { Clock, Cpu, Server, Settings, Shield, ShieldAlert } from '@lucide/svelte';
	import type { DaemonDirectoryItem } from '#lib/server/onboarding';

	interface Props {
		daemon: DaemonDirectoryItem;
	}

	let { daemon }: Props = $props();

	function formatRelative(iso: string): string {
		const ms = Date.now() - Date.parse(iso);
		if (!Number.isFinite(ms) || ms < 0) return 'just now';
		const seconds = Math.floor(ms / 1000);
		if (seconds < 60) return `${seconds}s ago`;
		const minutes = Math.floor(seconds / 60);
		if (minutes < 60) return `${minutes}m ago`;
		const hours = Math.floor(minutes / 60);
		if (hours < 24) return `${hours}h ago`;
		const days = Math.floor(hours / 24);
		return `${days}d ago`;
	}

	const sandboxSafe = $derived(daemon.sandboxMode !== 'host');
</script>

<article
	class="card preset-filled-surface-100-900 border-surface-200-800 space-y-4 border p-5 shadow-sm"
>
	<div class="flex flex-wrap items-start justify-between gap-3">
		<div class="flex items-start gap-3">
			<div
				class="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg {daemon.online
					? 'preset-tonal-success'
					: 'preset-tonal-surface'}"
			>
				<Server class="h-5 w-5" />
			</div>
			<div class="min-w-0 space-y-0.5">
				<div class="flex flex-wrap items-center gap-2">
					<h3 class="truncate font-mono text-sm font-semibold">{daemon.daemonId}</h3>
					{#if daemon.isMine}
						<span class="badge preset-tonal-primary text-xs">Yours</span>
					{/if}
				</div>
				<p class="text-surface-600-400 text-xs">
					{daemon.ownerName}
					<span class="text-surface-500">· {daemon.reviewerId}</span>
				</p>
			</div>
		</div>

		<div class="flex items-center gap-2">
			{#if daemon.isMine}
				<a
					href="/dashboard/daemons/{encodeURIComponent(daemon.daemonId)}"
					class="btn btn-sm preset-tonal-surface h-7 px-2.5 text-xs"
				>
					<Settings class="h-3.5 w-3.5" />
					<span>Settings</span>
				</a>
			{/if}
			<span
				class="badge flex items-center gap-1.5 text-xs {daemon.online
					? 'preset-tonal-success'
					: 'preset-tonal-surface'}"
			>
				<span
					class="h-2 w-2 rounded-full {daemon.online
						? 'bg-success-500'
						: 'bg-surface-400-600'}"
				></span>
				<span>{daemon.online ? 'Online' : 'Offline'}</span>
			</span>
		</div>
	</div>

	<div class="flex flex-wrap items-center gap-2">
		<span class="badge preset-outlined-surface-200-800 flex items-center gap-1 text-xs">
			<Cpu class="h-3 w-3" />
			<span>{daemon.platform}</span>
		</span>
		<span class="badge preset-outlined-surface-200-800 text-xs">v{daemon.version}</span>
		<span
			class="badge flex items-center gap-1 text-xs {sandboxSafe
				? 'preset-tonal-success'
				: 'preset-tonal-warning'}"
		>
			{#if sandboxSafe}
				<Shield class="h-3 w-3" />
			{:else}
				<ShieldAlert class="h-3 w-3" />
			{/if}
			<span>{daemon.sandboxMode}</span>
		</span>
		<span class="text-surface-500 ml-auto flex items-center gap-1 text-xs">
			<Clock class="h-3 w-3" />
			<span>Seen {formatRelative(daemon.lastSeenAt)}</span>
		</span>
	</div>

	{#if daemon.programEntries.length > 0}
		<div class="border-surface-200-800 flex flex-wrap items-center gap-1.5 border-t pt-3">
			<span class="text-surface-500 mr-1 text-xs">Programs:</span>
			{#each daemon.programEntries as prog (prog.id)}
				<span class="badge preset-tonal-surface text-xs" title={prog.id}>{prog.name}</span>
			{/each}
		</div>
	{/if}
</article>
