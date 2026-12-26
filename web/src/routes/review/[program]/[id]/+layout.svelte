<script lang="ts">
	import { onMount } from 'svelte';
	import {
		ArrowLeft,
		Bot,
		CheckSquare,
		ExternalLink,
		FileSearch,
		LayoutDashboard,
		LoaderCircle,
		MessageSquare,
		Play,
		ShieldCheck,
		Square
	} from '@lucide/svelte';
	import { Navigation } from '@skeletonlabs/skeleton-svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { page } from '$app/state';
	import SidebarShell from '#lib/components/SidebarShell.svelte';
	import { summarizeFeedbackAndChanges } from '#lib/feedback';
	import { formatHours, isAriProjectDecided, isReviewSentForLatest } from '#lib/queue';
	import { ReviewState, setReviewContext } from '#lib/review-context.svelte';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	const review = setReviewContext(new ReviewState(data.programSlug, data.projectId));

	const basePath = $derived(
		`/review/${encodeURIComponent(data.programSlug)}/${encodeURIComponent(data.projectId)}`
	);

	const effectiveAudit = $derived(review.localAudit ?? data.snapshot.latestAudit ?? null);
	const effectiveRec = $derived(
		review.localRecommendation ?? data.snapshot.latestRecommendation ?? null
	);
	const effectiveHumanReview = $derived.by(() => {
		const local = review.localHumanReview;
		const server = data.snapshot.latestHumanReview;
		if (!local) return server;
		if (!server) return local;
		return local.updatedAt >= server.updatedAt ? local : server;
	});
	const claim = $derived(data.snapshot.assignment.reviewerClaim);
	const claimedByMe = $derived(claim?.reviewerId === data.reviewerId);
	const lease = $derived(data.snapshot.assignment.daemonLease);
	const leaseByOther = $derived(
		Boolean(lease && lease.reviewerId !== data.reviewerId && lease.status !== 'released' && lease.status !== 'expired')
	);
	const leaseActiveByOther = $derived(
		Boolean(leaseByOther && lease?.status === 'running')
	);

	const issueCount = $derived.by(() => {
		const checkIssues = (effectiveAudit?.checks ?? []).filter(
			(c) => c.status === 'fail' || c.status === 'error' || c.status === 'warn'
		).length;
		const ariWarnings = review.project?.warnings.length ?? 0;
		return checkIssues + ariWarnings;
	});

	const demoRunning = $derived(
		review.demoState?.status === 'running' || review.demoState?.status === 'preparing'
	);

	const projectTitle = $derived(review.project?.ship.title ?? data.projectId);
	const projectMaker = $derived(review.project?.ship.author ?? null);
	const projectHours = $derived(
		review.project
			? review.project.hours.hackatimeSeconds +
					review.project.hours.devlogSeconds +
					review.project.hours.lapseSeconds
			: null
	);

	const acpBusy = $derived(Boolean(review.activeTriageJob || review.activeChatJob));

	const feedbackCount = $derived(
		summarizeFeedbackAndChanges({
			basePath,
			feedback: data.feedback,
			audit: effectiveAudit,
			acpChecks: review.acpChecks,
			recommendation: effectiveRec,
			humanReview: effectiveHumanReview
		}).length + (data.feedback.overallComment.trim() ? 1 : 0)
	);

	const navItems = $derived([
		{
			label: 'Overview',
			href: `${basePath}/overview`,
			icon: LayoutDashboard,
			badge: null as string | null,
			dot: null as string | null
		},
		{
			label: 'Checks',
			href: `${basePath}/checks`,
			icon: ShieldCheck,
			badge: issueCount > 0 ? String(issueCount) : null,
			dot: null as string | null
		},
		{
			label: 'Evidence',
			href: `${basePath}/evidence`,
			icon: FileSearch,
			badge: null,
			dot: null as string | null
		},
		{
			label: 'Demo',
			href: `${basePath}/demo`,
			icon: Play,
			badge: null,
			dot: demoRunning ? 'bg-success-500' : null
		},
		{
			label: 'Decision',
			href: `${basePath}/decision`,
			icon: CheckSquare,
			badge: null,
			dot: effectiveRec || effectiveHumanReview ? 'bg-primary-500' : null
		},
		{
			label: 'ACP',
			href: `${basePath}/acp`,
			icon: Bot,
			badge: feedbackCount > 0 ? String(feedbackCount) : null,
			dot: acpBusy ? 'bg-primary-500 animate-pulse' : null
		},
		{
			label: 'Comments',
			href: `${basePath}/comments`,
			icon: MessageSquare,
			badge: data.comments.length > 0 ? String(data.comments.length) : null,
			dot: null as string | null
		}
	]);

	let lastAutoReconciledKey = $state('');

	$effect(() => {
		const proj = review.project;
		if (!proj || !isAriProjectDecided(proj)) return;
		if (isReviewSentForLatest(data.snapshot.latestHumanReview, effectiveRec)) return;
		const reconcileKey = `${data.programSlug}:${data.projectId}:${effectiveRec?.recommendationId ?? 'none'}`;
		if (lastAutoReconciledKey === reconcileKey) return;
		lastAutoReconciledKey = reconcileKey;

		const fd = new FormData();
		fd.set('source', 'auto_reconcile');
		fd.set('projectTitle', proj.ship.title);
		if (proj.recorded?.decision) {
			fd.set('decision', proj.recorded.decision);
		} else if (
			proj.ship.status === 'approved' ||
			proj.ship.status === 'changes' ||
			proj.ship.status === 'rejected'
		) {
			fd.set('decision', proj.ship.status);
		}
		if (proj.recorded?.decidedAt) {
			fd.set('decidedAt', proj.recorded.decidedAt);
		}

		void fetch(`${basePath}/decision?/markSubmitted`, {
			method: 'POST',
			body: fd,
			headers: { 'x-sveltekit-action': 'true' }
		})
			.then((res) => {
				if (res.ok) return invalidateAll();
			})
			.catch(() => {
				// Best-effort sync
			});
	});

	onMount(() => {
		void review.connectAndLoad(data.daemonLinks, data.programSlug, data.projectId);
		return () => {
			review.destroy();
		};
	});
</script>

<SidebarShell sidebarWidthClass="w-72" mainMaxWidthClass="max-w-4xl">
	{#snippet header()}
		<div class="space-y-3 px-2">
			<a
				href="/dashboard/queue"
				class="text-surface-600-400 hover:text-surface-900-100 inline-flex items-center gap-1.5 text-xs font-medium"
			>
				<ArrowLeft class="h-3.5 w-3.5" />
				<span>Back to Queue</span>
			</a>

			<div class="space-y-1">
				<div class="flex flex-wrap items-center gap-1.5">
					<span class="badge preset-tonal-surface text-[10px]">{data.programName}</span>
					{#if review.project && review.project.ship.version > 1}
						<span class="badge preset-tonal-primary text-[10px]">
							v{review.project.ship.version}
						</span>
					{/if}
				</div>
				<h2 class="line-clamp-2 text-base font-bold tracking-tight">{projectTitle}</h2>
				{#if projectMaker || projectHours !== null}
					<p class="text-surface-500 text-xs">
						{projectMaker ?? ''}
						{#if projectMaker && projectHours !== null}
							·
						{/if}
						{#if projectHours !== null}
							{formatHours(projectHours)}
						{/if}
					</p>
				{/if}
			</div>

			<div class="flex flex-wrap gap-1.5">
				<a
					href={review.ariUrl}
					target="_blank"
					rel="noreferrer"
					class="btn btn-sm preset-tonal-surface h-7 px-2 text-[11px]"
				>
					<span>Ari</span>
					<ExternalLink class="h-3 w-3" />
				</a>
				{#if review.project?.ship.repoUrl}
					<a
						href={review.project.ship.repoUrl}
						target="_blank"
						rel="noreferrer"
						class="btn btn-sm preset-tonal-surface h-7 px-2 text-[11px]"
					>
						<span>Repo</span>
						<ExternalLink class="h-3 w-3" />
					</a>
				{/if}
				{#if review.project?.ship.demoUrl}
					<a
						href={review.project.ship.demoUrl}
						target="_blank"
						rel="noreferrer"
						class="btn btn-sm preset-tonal-surface h-7 px-2 text-[11px]"
					>
						<span>Demo</span>
						<ExternalLink class="h-3 w-3" />
					</a>
				{/if}
			</div>

			{#if claim}
				<div class="flex items-center justify-between gap-2 text-[11px]">
					<span class="text-surface-500 truncate">
						{claimedByMe ? 'Claimed by you' : `Claimed by ${data.claimOwnerName ?? claim.reviewerId}`}
					</span>
					{#if claimedByMe}
						<form method="POST" action="{basePath}?/releaseClaim" use:enhance>
							<button
								type="submit"
								class="text-surface-500 hover:text-surface-900-100 underline underline-offset-2"
							>
								Release
							</button>
						</form>
					{:else}
						<form method="POST" action="{basePath}?/takeoverTriage" use:enhance>
							<input type="hidden" name="daemonId" value={review.daemon?.daemonId ?? ''} />
							<button
								type="submit"
								class="text-primary-500 hover:underline underline-offset-2"
							>
								Take over
							</button>
						</form>
					{/if}
				</div>
			{/if}

			{#if leaseByOther && lease}
				<div class="flex items-center justify-between gap-2 text-[11px]">
					<span class="text-warning-500 truncate">
						{leaseActiveByOther ? 'Triaging' : 'Triaged'} by {data.leaseOwnerName ?? lease.reviewerId}
					</span>
					<form method="POST" action="{basePath}?/takeoverTriage" use:enhance>
						<input type="hidden" name="daemonId" value={review.daemon?.daemonId ?? ''} />
						<button
							type="submit"
							class="text-primary-500 hover:underline underline-offset-2"
						>
							Transfer
						</button>
					</form>
				</div>
			{/if}
		</div>
	{/snippet}

	{#snippet nav()}
		<Navigation.Menu class="flex flex-col gap-1">
			{#each navItems as item (item.href)}
				{@const Icon = item.icon}
				{@const active = page.url.pathname === item.href}
				<Navigation.TriggerAnchor
					href={item.href}
					class="w-full justify-between gap-2 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors {active
						? 'preset-filled-primary-500'
						: 'text-surface-700-300 hover:bg-surface-200-800/60'}"
				>
					<div class="flex min-w-0 items-center gap-2.5">
						<Icon class="h-4 w-4 shrink-0" />
						<Navigation.TriggerText class="truncate">{item.label}</Navigation.TriggerText>
					</div>
					{#if item.badge}
						<span
							class="rounded-full px-1.5 py-0.5 text-[10px] leading-none {active
								? 'bg-white/20 text-white'
								: 'preset-tonal-warning'}"
						>
							{item.badge}
						</span>
					{:else if item.dot}
						<span class="h-2 w-2 shrink-0 rounded-full {item.dot}"></span>
					{/if}
				</Navigation.TriggerAnchor>
			{/each}
		</Navigation.Menu>
	{/snippet}

	{#snippet footer()}
		<div class="space-y-3">
			{#if demoRunning}
				<button
					type="button"
					class="btn preset-filled-error-500 w-full text-sm"
					disabled={!review.daemon || review.demoBusy}
					onclick={() => void review.stopDemo()}
				>
					{#if review.demoBusy}
						<LoaderCircle class="h-4 w-4 animate-spin" />
					{:else}
						<Square class="h-4 w-4" />
					{/if}
					<span>Stop Demo</span>
				</button>
			{:else}
				<button
					type="button"
					class="btn preset-filled-primary-500 w-full text-sm"
					disabled={!review.daemon || review.demoBusy}
					onclick={() => void review.launchDemo()}
				>
					{#if review.demoBusy}
						<LoaderCircle class="h-4 w-4 animate-spin" />
					{:else}
						<Play class="h-4 w-4" />
					{/if}
					<span>Launch Demo</span>
				</button>
			{/if}

			{#if effectiveRec}
				<div class="text-surface-500 px-1 text-center text-[11px]">
					ACP recommends <span class="font-medium capitalize">{effectiveRec.decision}</span>
				</div>
			{:else if !review.daemon && !review.connecting}
				<div class="text-surface-500 px-1 text-center text-[11px]">
					Local daemon offline
				</div>
			{/if}
		</div>
	{/snippet}

	{@render children()}
</SidebarShell>
