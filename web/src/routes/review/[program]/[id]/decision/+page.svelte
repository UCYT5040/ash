<script lang="ts">
	import { ArrowRightLeft, LoaderCircle, User } from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import DecisionForm from '#lib/components/review/DecisionForm.svelte';
	import { getReviewContext } from '#lib/review-context.svelte';
	import { toaster } from '#lib/toaster';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const review = getReviewContext();

	const basePath = $derived(
		`/review/${encodeURIComponent(data.programSlug)}/${encodeURIComponent(data.projectId)}`
	);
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
	const lease = $derived(data.snapshot.assignment.daemonLease);
	const claim = $derived(data.snapshot.assignment.reviewerClaim);
	const sessionOwnerId = $derived(
		data.snapshot.latestSession?.ownerReviewerId ?? lease?.reviewerId ?? null
	);
	const otherSessionOwner = $derived(
		Boolean(sessionOwnerId && sessionOwnerId !== data.reviewerId)
	);
	const otherClaimOwner = $derived(Boolean(claim && claim.reviewerId !== data.reviewerId));
	const ownerLabel = $derived(
		(sessionOwnerId ? data.reviewerNames[sessionOwnerId] : null) ??
			data.leaseOwnerName ??
			data.claimOwnerName ??
			sessionOwnerId ??
			'another reviewer'
	);
	const isOtherRunning = $derived(
		Boolean(otherSessionOwner && lease?.status === 'running')
	);

	let takingOver = $state(false);

	async function handleTakeoverAndTriage() {
		if (takingOver) return;
		takingOver = true;
		try {
			const fd = new FormData();
			if (review.daemon?.daemonId) fd.set('daemonId', review.daemon.daemonId);
			const res = await fetch(`${basePath}?/takeoverTriage`, {
				method: 'POST',
				body: fd,
				headers: { 'x-sveltekit-action': 'true' }
			});
			if (!res.ok) {
				toaster.error({ title: 'Could not transfer triage' });
				return;
			}
			await invalidateAll();
			if (review.daemon) {
				await review.runTriage({ takeover: true });
			} else {
				toaster.success({ title: 'Claim & lease transferred to you' });
			}
		} catch (err) {
			toaster.error({
				title: 'Could not transfer triage',
				description: err instanceof Error ? err.message : String(err)
			});
		} finally {
			takingOver = false;
		}
	}
</script>

<div class="space-y-6">
	<h1 class="text-2xl font-bold tracking-tight">Decision</h1>

	{#if otherSessionOwner || otherClaimOwner || !effectiveRec}
		<div
			class="card flex flex-wrap items-center justify-between gap-3 border px-4 py-3 text-sm {otherSessionOwner || otherClaimOwner
				? 'border-warning-500/30 bg-warning-500/10'
				: 'border-surface-200-800 bg-surface-100-900/50'}"
		>
			<div class="flex items-center gap-2.5">
				<User class="h-4 w-4 shrink-0" />
				<div class="space-y-0.5 text-xs">
					{#if isOtherRunning}
						<p class="font-medium">
							{ownerLabel} is currently triaging this project on their daemon.
						</p>
						<p class="text-surface-500">
							{#if !effectiveRec}
								No recommendation has been uploaded yet. Wait for them to finish, or transfer &amp; take over triage on your daemon.
							{:else}
								A previous recommendation is shown below. Transfer triage to run the latest turn on your daemon.
							{/if}
						</p>
					{:else if otherSessionOwner || otherClaimOwner}
						<p class="font-medium">
							{otherClaimOwner
								? `Claimed by ${data.claimOwnerName ?? claim?.reviewerId}`
								: `Last triaged by ${ownerLabel}`}.
						</p>
						<p class="text-surface-500">
							{#if !effectiveRec}
								No recommendation is available yet. Transfer &amp; take over triage to run it on your daemon (with prior transcript handoff).
							{:else}
								You can review their recommendation below, or take over to re-triage or chat on your daemon.
							{/if}
						</p>
					{:else}
						<p class="font-medium">No ACP recommendation yet.</p>
						<p class="text-surface-500">
							Run triage from the Checks or ACP tab, or write a manual decision below.
						</p>
					{/if}
				</div>
			</div>

			{#if otherSessionOwner || otherClaimOwner}
				<div class="flex flex-wrap items-center gap-2">
					<form method="POST" action="{basePath}?/takeoverTriage" use:enhance>
						<input type="hidden" name="daemonId" value={review.daemon?.daemonId ?? ''} />
						<button type="submit" class="btn btn-sm preset-tonal-surface">
							<ArrowRightLeft class="h-3.5 w-3.5" />
							<span>Transfer to me</span>
						</button>
					</form>
					{#if review.daemon}
						<button
							type="button"
							class="btn btn-sm preset-filled-primary-500"
							disabled={takingOver}
							onclick={() => void handleTakeoverAndTriage()}
						>
							{#if takingOver}
								<LoaderCircle class="h-3.5 w-3.5 animate-spin" />
								<span>Taking over...</span>
							{:else}
								<ArrowRightLeft class="h-3.5 w-3.5" />
								<span>Take over &amp; triage</span>
							{/if}
						</button>
					{/if}
				</div>
			{/if}
		</div>
	{/if}

	<DecisionForm
		project={review.project}
		recommendation={effectiveRec}
		humanReview={effectiveHumanReview}
		ariUrl={review.ariUrl}
		programSlug={data.programSlug}
		projectId={data.projectId}
		reviewerId={data.reviewerId}
		saveActionUrl={`${basePath}/decision?/saveDraft`}
		daemonConnected={Boolean(review.daemon)}
		onDraftSaved={(saved) => {
			review.localHumanReview = saved;
		}}
		onSendToAri={(draft) => review.saveDraftToAri(draft)}
	/>
</div>
