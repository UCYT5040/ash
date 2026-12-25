<script lang="ts">
	import {
		AlertTriangle,
		ArrowRight,
		ArrowRightLeft,
		Bot,
		CheckCircle2,
		CheckSquare,
		Clock,
		ExternalLink,
		FileSearch,
		LoaderCircle,
		MessageSquare,
		Play,
		ShieldAlert,
		ShieldCheck,
		User,
		XCircle
	} from '@lucide/svelte';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import { formatHours, isAriProjectDecided, isReviewSentForLatest } from '#lib/queue';
	import { getReviewContext } from '#lib/review-context.svelte';
	import { toaster } from '#lib/toaster';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const review = getReviewContext();

	const basePath = $derived(
		`/review/${encodeURIComponent(data.programSlug)}/${encodeURIComponent(data.projectId)}`
	);
	const effectiveAudit = $derived(review.localAudit ?? data.snapshot.latestAudit ?? null);
	const effectiveRec = $derived(
		review.localRecommendation ?? data.snapshot.latestRecommendation ?? null
	);
	const humanReview = $derived(data.snapshot.latestHumanReview);
	const proj = $derived(review.project);

	const lease = $derived(data.snapshot.assignment.daemonLease);
	const claim = $derived(data.snapshot.assignment.reviewerClaim);
	const sessionOwnerId = $derived(
		data.snapshot.latestSession?.ownerReviewerId ?? lease?.reviewerId ?? null
	);
	const otherSessionOwner = $derived(Boolean(sessionOwnerId && sessionOwnerId !== data.reviewerId));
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

	const isSubmitted = $derived(
		isReviewSentForLatest(humanReview, effectiveRec) || Boolean(proj && isAriProjectDecided(proj))
	);

	const activeDecision = $derived(
		humanReview?.finalDecision ?? effectiveRec?.decision ?? null
	);
	const decisionTone = $derived.by(() => {
		if (activeDecision === 'approved') return 'preset-tonal-success';
		if (activeDecision === 'changes') return 'preset-tonal-warning';
		if (activeDecision === 'rejected') return 'preset-tonal-error';
		return 'preset-tonal-surface';
	});

	const staticChecks = $derived(effectiveAudit?.checks ?? []);
	const staticTallies = $derived({
		pass: staticChecks.filter((c) => c.status === 'pass').length,
		warn: staticChecks.filter((c) => c.status === 'warn').length,
		fail: staticChecks.filter((c) => c.status === 'fail' || c.status === 'error').length
	});
	const acpTallies = $derived({
		pass: review.acpChecks.filter((c) => c.status === 'pass').length,
		warn: review.acpChecks.filter((c) => c.status === 'warn').length,
		fail: review.acpChecks.filter((c) => c.status === 'fail').length
	});
	const nonPassingChecks = $derived(
		staticChecks.filter((c) => c.status !== 'pass')
	);
	const dispositionByCheckId = $derived(
		new Map((effectiveRec?.flagDispositions ?? []).map((d) => [d.checkId, d]))
	);

	const aiUseEntry = $derived.by(() => {
		const meta = proj?.ship.meta;
		if (!meta) return null;
		for (const [k, v] of Object.entries(meta)) {
			if (k.toLowerCase().includes('ai')) {
				return Array.isArray(v) ? v.join(', ') : v;
			}
		}
		return null;
	});

	const displayInternalNote = $derived(
		humanReview?.editedDraft?.audit ?? effectiveRec?.internalNote ?? ''
	);
	const displayMakerNote = $derived(
		humanReview?.editedDraft?.note ?? effectiveRec?.draftNote ?? ''
	);
	const displayTechFeatures = $derived(
		humanReview?.editedDraft?.technicalFeatures ?? effectiveRec?.technicalFeatures ?? ''
	);
	const displayDeflateSeconds = $derived(
		humanReview?.editedDraft?.deflateSeconds ?? effectiveRec?.deflateSeconds ?? null
	);
	const displayDeflationReason = $derived(
		humanReview?.editedDraft?.deflationReason ?? effectiveRec?.deflationReason ?? ''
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
			}
		} finally {
			takingOver = false;
		}
	}
</script>

<div class="space-y-6">
	<header class="flex flex-wrap items-start justify-between gap-3">
		<div class="space-y-1">
			<h1 class="text-2xl font-bold tracking-tight">Overview</h1>
			<p class="text-surface-500 text-sm">
				Summary of the decision, reasoning, checks, and evidence for this submission.
			</p>
		</div>
		<div class="flex flex-wrap items-center gap-2">
			<a href={review.ariUrl} target="_blank" rel="noreferrer" class="btn btn-sm preset-tonal-surface">
				<span>Open in Ari</span>
				<ExternalLink class="h-3.5 w-3.5" />
			</a>
			<a href="{basePath}/decision" class="btn btn-sm preset-filled-primary-500">
				<CheckSquare class="h-3.5 w-3.5" />
				<span>Open Decision</span>
			</a>
		</div>
	</header>

	{#if otherSessionOwner || otherClaimOwner}
		<div
			class="card border-warning-500/30 bg-warning-500/10 flex flex-wrap items-center justify-between gap-3 border px-4 py-3 text-xs"
		>
			<div class="flex items-center gap-2">
				<User class="h-4 w-4 shrink-0" />
				<span>
					{#if isOtherRunning}
						<strong>{ownerLabel}</strong> is currently triaging this project on their daemon.
					{:else if otherClaimOwner}
						Claimed by <strong>{data.claimOwnerName ?? claim?.reviewerId}</strong>.
					{:else}
						Last triaged by <strong>{ownerLabel}</strong>.
					{/if}
				</span>
			</div>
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
		</div>
	{/if}

	<StageCard
		title="Decision Summary"
		description={effectiveRec
			? effectiveRec.source === 'deterministic'
				? 'Blocked automatically by failed static checks — ACP did not run.'
				: 'Recommended decision and reasoning from ACP triage.'
			: 'No recommendation has been generated yet.'}
	>
		{#if !effectiveRec && !humanReview}
			<div class="flex flex-wrap items-center justify-between gap-3 text-sm">
				<p class="text-surface-500">
					{#if isOtherRunning}
						{ownerLabel} is still running triage. Check back shortly or take over triage on your daemon.
					{:else}
						Run checks &amp; triage from your daemon to generate a decision summary.
					{/if}
				</p>
				{#if review.daemon && !isOtherRunning}
					<button
						type="button"
						class="btn btn-sm preset-filled-primary-500"
						onclick={() => void review.runTriage()}
					>
						<Play class="h-3.5 w-3.5" />
						<span>Run triage</span>
					</button>
				{/if}
			</div>
		{:else}
			<div class="space-y-4">
				<div class="flex flex-wrap items-center gap-2">
					{#if activeDecision}
						<span class="badge {decisionTone} flex items-center gap-1 capitalize">
							{#if activeDecision === 'approved'}
								<CheckCircle2 class="h-3.5 w-3.5" />
							{:else if activeDecision === 'changes'}
								<AlertTriangle class="h-3.5 w-3.5" />
							{:else}
								<XCircle class="h-3.5 w-3.5" />
							{/if}
							<span>{activeDecision === 'changes' ? 'Request Changes' : activeDecision}</span>
						</span>
					{/if}
					{#if effectiveRec?.source === 'deterministic'}
						<span class="badge preset-tonal-warning flex items-center gap-1">
							<ShieldAlert class="h-3.5 w-3.5" />
							<span>Deterministic</span>
						</span>
					{:else if effectiveRec}
						<span class="badge preset-tonal-surface flex items-center gap-1">
							<Bot class="h-3.5 w-3.5" />
							<span>ACP</span>
						</span>
					{/if}
					{#if effectiveRec?.confidence !== undefined}
						<span class="badge preset-tonal-surface">
							{Math.round(effectiveRec.confidence * 100)}% confidence
						</span>
					{/if}
					{#if isSubmitted}
						<span class="badge preset-tonal-success">Submitted</span>
					{:else if humanReview}
						<span class="badge preset-tonal-primary capitalize">Draft: {humanReview.status}</span>
					{/if}
					{#if activeDecision === 'approved' && displayDeflateSeconds}
						<span class="badge preset-tonal-warning">
							Deflate {formatHours(displayDeflateSeconds)}
						</span>
					{/if}
				</div>

				{#if effectiveRec?.summary}
					<p class="text-sm leading-relaxed">{effectiveRec.summary}</p>
				{/if}

				<div class="grid gap-3 md:grid-cols-2">
					<div class="border-surface-200-800 space-y-1 rounded-lg border p-3">
						<div class="text-surface-500 text-xs font-medium">Internal audit reasoning</div>
						<p class="whitespace-pre-wrap text-xs leading-relaxed">
							{displayInternalNote || '—'}
						</p>
					</div>
					<div class="border-surface-200-800 space-y-1 rounded-lg border p-3">
						<div class="text-surface-500 text-xs font-medium">Note to maker</div>
						<p class="whitespace-pre-wrap text-xs leading-relaxed">
							{displayMakerNote || '—'}
						</p>
					</div>
				</div>

				{#if displayTechFeatures || displayDeflationReason}
					<div class="grid gap-3 md:grid-cols-2">
						{#if displayTechFeatures}
							<div class="border-surface-200-800 space-y-1 rounded-lg border p-3">
								<div class="text-surface-500 text-xs font-medium">Technical features</div>
								<p class="whitespace-pre-wrap text-xs leading-relaxed">{displayTechFeatures}</p>
							</div>
						{/if}
						{#if displayDeflationReason}
							<div class="border-surface-200-800 space-y-1 rounded-lg border p-3">
								<div class="text-surface-500 text-xs font-medium">Deflation reason</div>
								<p class="whitespace-pre-wrap text-xs leading-relaxed">{displayDeflationReason}</p>
							</div>
						{/if}
					</div>
				{/if}
			</div>
		{/if}
	</StageCard>

	<StageCard
		title="Checks & Flags"
		description="Key static checks, ACP assessments, and Ari warnings tied to the recommendation."
	>
		<div class="space-y-4">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<div class="flex flex-wrap items-center gap-2 text-xs">
					<span class="badge preset-tonal-success">{staticTallies.pass} static pass</span>
					{#if staticTallies.warn > 0}
						<span class="badge preset-tonal-warning">{staticTallies.warn} warn</span>
					{/if}
					{#if staticTallies.fail > 0}
						<span class="badge preset-tonal-error">{staticTallies.fail} fail</span>
					{/if}
					{#if review.acpChecks.length > 0}
						<span class="badge preset-tonal-surface">
							ACP: {acpTallies.pass} pass · {acpTallies.warn} warn · {acpTallies.fail} fail
						</span>
					{/if}
					{#if (proj?.warnings.length ?? 0) > 0}
						<span class="badge preset-tonal-warning">
							{proj?.warnings.length} Ari warning{proj?.warnings.length === 1 ? '' : 's'}
						</span>
					{/if}
				</div>
				<a href="{basePath}/checks" class="text-primary-500 inline-flex items-center gap-1 text-xs font-medium hover:underline">
					<span>View all checks</span>
					<ArrowRight class="h-3 w-3" />
				</a>
			</div>

			{#if nonPassingChecks.length > 0}
				<div class="space-y-2">
					{#each nonPassingChecks as check (check.checkId)}
						{@const disp = dispositionByCheckId.get(check.checkId)}
						<div class="border-surface-200-800 space-y-1 rounded-lg border p-3 text-xs">
							<div class="flex flex-wrap items-center justify-between gap-2">
								<div class="flex items-center gap-2">
									<span
										class="badge text-[10px] uppercase {check.status === 'warn'
											? 'preset-tonal-warning'
											: 'preset-tonal-error'}"
									>
										{check.status}
									</span>
									<span class="font-medium">{check.title}</span>
								</div>
								{#if disp}
									<span
										class="badge text-[10px] capitalize {disp.action === 'dismiss'
											? 'preset-tonal-surface'
											: 'preset-tonal-warning'}"
									>
										ACP: {disp.action}
									</span>
								{/if}
							</div>
							<p class="text-surface-600-400">{check.summary}</p>
							{#if disp?.reason}
								<p class="text-surface-500 italic">Disposition: {disp.reason}</p>
							{/if}
						</div>
					{/each}
				</div>
			{:else if staticChecks.length > 0}
				<p class="text-surface-500 flex items-center gap-1.5 text-xs">
					<ShieldCheck class="text-success-500 h-4 w-4" />
					<span>All static checks passed.</span>
				</p>
			{:else}
				<p class="text-surface-500 text-xs">No checks have run yet.</p>
			{/if}

			{#if proj && proj.warnings.length > 0}
				<div class="space-y-2">
					<div class="text-surface-500 text-xs font-medium">Ari Warnings</div>
					{#each proj.warnings as w (w.id)}
						<div class="border-surface-200-800 space-y-0.5 rounded-lg border p-3 text-xs">
							<div class="flex items-center gap-2">
								<span
									class="badge text-[10px] uppercase {w.severity === 'danger'
										? 'preset-tonal-error'
										: 'preset-tonal-warning'}"
								>
									{w.kind}
								</span>
								<span class="font-medium">{w.title}</span>
							</div>
							<p class="text-surface-600-400 whitespace-pre-wrap">{w.what}</p>
						</div>
					{/each}
				</div>
			{/if}
		</div>
	</StageCard>

	<StageCard
		title="Evidence Snapshot"
		description="Tracked time, commits, lapses, AI disclosure, and prior projects."
	>
		<div class="space-y-4">
			{#if !proj}
				<p class="text-surface-500 text-xs">
					Connect your local daemon to load live Ari evidence details.
				</p>
			{:else}
				<div class="grid gap-3 sm:grid-cols-4">
					<div class="border-surface-200-800 rounded-lg border p-3">
						<div class="text-surface-500 flex items-center gap-1 text-[11px]">
							<Clock class="h-3 w-3" />
							<span>Hackatime</span>
						</div>
						<div class="mt-1 text-base font-semibold">{formatHours(proj.hours.hackatimeSeconds)}</div>
					</div>
					<div class="border-surface-200-800 rounded-lg border p-3">
						<div class="text-surface-500 text-[11px]">Lapses</div>
						<div class="mt-1 text-base font-semibold">
							{formatHours(proj.hours.lapseSeconds)}
							<span class="text-surface-500 text-xs font-normal">({proj.evidence.clips.length})</span>
						</div>
					</div>
					<div class="border-surface-200-800 rounded-lg border p-3">
						<div class="text-surface-500 text-[11px]">Commits</div>
						<div class="mt-1 text-base font-semibold">{proj.evidence.commits.length}</div>
					</div>
					<div class="border-surface-200-800 rounded-lg border p-3">
						<div class="text-surface-500 text-[11px]">Past projects</div>
						<div class="mt-1 text-base font-semibold">{proj.pastProjects.length}</div>
					</div>
				</div>

				{#if proj.automaticCutNotes.length > 0}
					<div class="border-warning-500/30 bg-warning-500/10 space-y-1 rounded-lg border p-3 text-xs">
						<div class="font-medium">Ari automatic / Fraud Squad cuts</div>
						{#each proj.automaticCutNotes as cut, idx (idx)}
							<p>{cut}</p>
						{/each}
					</div>
				{/if}

				{#if aiUseEntry}
					<div class="border-surface-200-800 space-y-1 rounded-lg border p-3 text-xs">
						<div class="text-surface-500 font-medium">AI disclosure</div>
						<p class="whitespace-pre-wrap">{aiUseEntry}</p>
					</div>
				{/if}
			{/if}

			<div class="flex flex-wrap items-center justify-between gap-2 text-xs">
				<div class="flex items-center gap-3">
					<a href="{basePath}/evidence" class="text-primary-500 inline-flex items-center gap-1 font-medium hover:underline">
						<FileSearch class="h-3.5 w-3.5" />
						<span>Inspect evidence</span>
					</a>
					<a href="{basePath}/demo" class="text-primary-500 inline-flex items-center gap-1 font-medium hover:underline">
						<Play class="h-3.5 w-3.5" />
						<span>Demo ({review.demoState?.status ?? 'idle'})</span>
					</a>
					<a href="{basePath}/comments" class="text-primary-500 inline-flex items-center gap-1 font-medium hover:underline">
						<MessageSquare class="h-3.5 w-3.5" />
						<span>Comments ({data.comments.length})</span>
					</a>
				</div>
				<a href="{basePath}/acp" class="text-surface-500 hover:text-surface-900-100 inline-flex items-center gap-1 hover:underline">
					<Bot class="h-3.5 w-3.5" />
					<span>ACP session</span>
				</a>
			</div>
		</div>
	</StageCard>
</div>
