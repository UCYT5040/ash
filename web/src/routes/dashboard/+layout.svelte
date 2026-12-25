<script lang="ts">
	import { GraduationCap, House, Inbox, LogOut, Server, SlidersHorizontal } from '@lucide/svelte';
	import { Navigation } from '@skeletonlabs/skeleton-svelte';
	import { goto, invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import AshLogo from '#lib/components/AshLogo.svelte';
	import SidebarShell from '#lib/components/SidebarShell.svelte';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const navItems = [
		{ label: 'Home', href: '/dashboard', icon: House, exact: true },
		{ label: 'Queue', href: '/dashboard/queue', icon: Inbox, exact: false },
		{ label: 'Daemons', href: '/dashboard/daemons', icon: Server, exact: false },
		{ label: 'Customize', href: '/dashboard/customize', icon: SlidersHorizontal, exact: false },
		{ label: 'Learning', href: '/dashboard/learning', icon: GraduationCap, exact: false }
	];

	function isActive(href: string, exact: boolean): boolean {
		const path = page.url.pathname;
		return exact ? path === href : path === href || path.startsWith(`${href}/`);
	}

	let signingOut = $state(false);
	async function handleSignOut() {
		signingOut = true;
		try {
			await fetch('/api/auth/sign-out', { method: 'POST' });
			await invalidateAll();
			await goto('/');
		} finally {
			signingOut = false;
		}
	}
</script>

<SidebarShell sidebarWidthClass="w-64" mainMaxWidthClass="max-w-5xl">
	{#snippet header()}
		<a href="/dashboard" class="block">
			<AshLogo />
		</a>
	{/snippet}

	{#snippet nav()}
		<Navigation.Menu class="flex flex-col gap-1">
			{#each navItems as item (item.href)}
				{@const active = isActive(item.href, item.exact)}
				{@const Icon = item.icon}
				<Navigation.TriggerAnchor
					href={item.href}
					class="w-full justify-start gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors {active
						? 'preset-filled-primary-500'
						: 'text-surface-700-300 hover:bg-surface-200-800/60'}"
				>
					<Icon class="h-4 w-4 shrink-0" />
					<Navigation.TriggerText>{item.label}</Navigation.TriggerText>
				</Navigation.TriggerAnchor>
			{/each}
		</Navigation.Menu>
	{/snippet}

	{#snippet footer()}
		<div class="space-y-3">
			<div class="px-2">
				<div class="truncate text-sm font-medium">{data.user.name}</div>
				<div class="text-surface-500 truncate font-mono text-xs">{data.reviewerId}</div>
			</div>
			<button
				type="button"
				class="btn preset-tonal-surface w-full justify-start gap-2 text-sm"
				onclick={handleSignOut}
				disabled={signingOut}
			>
				<LogOut class="h-4 w-4" />
				<span>{signingOut ? 'Signing out...' : 'Sign out'}</span>
			</button>
		</div>
	{/snippet}

	{@render children()}
</SidebarShell>
