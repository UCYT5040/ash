<script lang="ts">
	import type { AriProject, AuditBundle, CheckResult, Recommendation } from '@ash/shared';
	import {
		AlertTriangle,
		Bot,
		CheckCircle2,
		ChevronDown,
		ChevronUp,
		ExternalLink,
		Eye,
		EyeOff,
		LoaderCircle,
		MessageSquare,
		MinusCircle,
		Play,
		RefreshCw,
		RotateCcw,
		ShieldAlert,
		Square,
		Trash2,
		XCircle
	} from '@lucide/svelte';
	import StageCard from '#lib/components/daemon/StageCard.svelte';
	import type { AcpCheckResultRecord } from '#lib/daemon-client';
	import {
		getEffectiveAcpDisposition,
		getEffectiveStaticDisposition,
		type ReviewFeedbackState
	} from '#lib/feedback';

	interface Props {
		project: AriProject | null;
		audit: AuditBundle | null;
		recommendation: Recommendation | null;
		acpChecks: AcpCheckResultRecord[];
		feedback: ReviewFeedbackState;
		canRunActions: boolean;
		checksRunning: boolean;
		triageRunning: boolean;
		activeCheckJobId?: string | null;
		activeTriageJobId?: string | null;
		acpHref?: string;
		onRunChecks: () => void;
		onRunTriage: () => void;
		onFreshRetriage?: () => void;
		onClearCache?: () => void;
		onCancelJob?: (jobId: string) => void;
		onSaveFeedback: (next: ReviewFeedbackState) => Promise<void>;
	}

	let {
		project,
		audit,
		recommendation,
		acpChecks,
		feedback,
		canRunActions,
		checksRunning,
		triageRunning,
		activeCheckJobId = null,
		activeTriageJobId = null,
		acpHref,
		onRunChecks,
		onRunTriage,
		onFreshRetriage,
		onClearCache,
		onCancelJob,
		onSaveFeedback
	}: Props = $props();

	let filter = $state<'all' | 'issues' | 'passed'>('all');
	let expanded = $state<Record<string, boolean>>({});
	let openCommentKey = $state<string | null>(null);
	let commentDraft = $state('');
	let savingFeedback = $state(false);

	const STATUS_ORDER: Record<CheckResult['status'], number> = {
		fail: 0,
		error: 1,
		warn: 2,
		pass: 3,
		skip: 4
	};

	const counts = $derived.by(() => {
		const c = { fail: 0, warn: 0, pass: 0, skip: 0 };
		for (const r of audit?.checks ?? []) {
			if (r.status === 'fail' || r.status === 'error') c.fail += 1;
			else if (r.status === 'warn') c.warn += 1;
			else if (r.status === 'pass') c.pass += 1;
			else c.skip += 1;
		}
		return c;
	});

	const visibleChecks = $derived.by(() => {
		const list = [...(audit?.checks ?? [])];
		list.sort((a, b) => {
			const sDiff = STATUS_ORDER[a.status] - STATUS_ORDER[b.status];
			if (sDiff !== 0) return sDiff;
			const sevRank = (s: CheckResult['severity']) =>
				s === 'blocker' ? 0 : s === 'warning' ? 1 : 2;
			return sevRank(a.severity) - sevRank(b.severity);
		});
		if (filter === 'issues') {
			return list.filter((c) => c.status === 'fail' || c.status === 'error' || c.status === 'warn');
		}
		if (filter === 'passed') {
			return list.filter((c) => c.status === 'pass');
		}
		return list;
	});

	const dispositionMap = $derived(
		new Map((recommendation?.flagDispositions ?? []).map((d) => [d.checkId, d]))
	);

	function toggle(id: string) {
		expanded = { ...expanded, [id]: !expanded[id] };
	}

	function openCommentEditor(kind: 'static' | 'acp', checkId: string) {
		const key = `${kind}:${checkId}`;
		if (openCommentKey === key) {
			openCommentKey = null;
			return;
		}
		openCommentKey = key;
		commentDraft =
			kind === 'static'
				? (feedback.staticChecks[checkId]?.comment ?? '')
				: (feedback.acpChecks[checkId]?.comment ?? '');
	}

	async function commitStaticFeedback(
		checkId: string,
		patch: { disposition?: 'uphold' | 'dismiss' | null; comment?: string }
	) {
		savingFeedback = true;
		try {
			const prev = feedback.staticChecks[checkId] ?? {};
			const nextEntry = { ...prev, ...patch };
			const nextStatic = { ...feedback.staticChecks };
			if (!nextEntry.disposition && !nextEntry.comment?.trim()) {
				delete nextStatic[checkId];
			} else {
				nextStatic[checkId] = {
					...(nextEntry.disposition ? { disposition: nextEntry.disposition } : {}),
					...(nextEntry.comment?.trim() ? { comment: nextEntry.comment.trim() } : {})
				};
			}
			await onSaveFeedback({ ...feedback, staticChecks: nextStatic });
		} finally {
			savingFeedback = false;
		}
	}

	async function commitAcpFeedback(
		checkId: string,
		patch: { disposition?: 'uphold' | 'dismiss' | null; comment?: string }
	) {
		savingFeedback = true;
		try {
			const prev = feedback.acpChecks[checkId] ?? {};
			const nextEntry = { ...prev, ...patch };
			const nextAcp = { ...feedback.acpChecks };
			if (!nextEntry.disposition && !nextEntry.comment?.trim()) {
				delete nextAcp[checkId];
			} else {
				nextAcp[checkId] = {
					...(nextEntry.disposition ? { disposition: nextEntry.disposition } : {}),
					...(nextEntry.comment?.trim() ? { comment: nextEntry.comment.trim() } : {})
				};
			}
			await onSaveFeedback({ ...feedback, acpChecks: nextAcp });
		} finally {
			savingFeedback = false;
		}
	}

	async function saveOpenComment(kind: 'static' | 'acp', checkId: string) {
		if (kind === 'static') {
			await commitStaticFeedback(checkId, { comment: commentDraft });
		} else {
			await commitAcpFeedback(checkId, { comment: commentDraft });
		}
		openCommentKey = null;
	}

	function statusTone(status: string) {
		if (status === 'fail' || status === 'error') return 'preset-tonal-error';
		if (status === 'warn') return 'preset-tonal-warning';
		if (status === 'pass') return 'preset-tonal-success';
		return 'preset-tonal-surface';
	}
</script>

<div class="space-y-6">
	<div class="flex flex-wrap items-center justify-between gap-3">
		<div class="flex flex-wrap items-center gap-2 text-xs">
			{#if audit}
				<span class="badge preset-tonal-error">{counts.fail} fail</span>
				<span class="badge preset-tonal-warning">{counts.warn} warn</span>
				<span class="badge preset-tonal-success">{counts.pass} pass</span>
				<span class="badge preset-tonal-surface">{counts.skip} skip</span>
			{/if}
		</div>

		<div class="flex flex-wrap items-center gap-2">
			{#if onClearCache}
				<button
					type="button"
					class="btn btn-sm preset-tonal-surface"
					disabled={!canRunActions || checksRunning || triageRunning}
					onclick={onClearCache}
					title="Clear cached static audit and ACP session for this project"
				>
					<Trash2 class="h-3.5 w-3.5" />
					<span>Clear cache</span>
				</button>
			{/if}
			{#if checksRunning && activeCheckJobId && onCancelJob}
				<button
					type="button"
					class="btn btn-sm preset-tonal-error"
					onclick={() => onCancelJob(activeCheckJobId!)}
				>
					<Square class="h-3.5 w-3.5" />
					<span>Cancel checks</span>
				</button>
			{:else}
				<button
					type="button"
					class="btn btn-sm preset-tonal-surface"
					disabled={!canRunActions || checksRunning}
					onclick={onRunChecks}
				>
					{#if checksRunning}
						<LoaderCircle class="h-3.5 w-3.5 animate-spin" />
						<span>Running checks...</span>
					{:else}
						<RefreshCw class="h-3.5 w-3.5" />
						<span>Re-run checks</span>
					{/if}
				</button>
			{/if}
			{#if onFreshRetriage && !triageRunning}
				<button
					type="button"
					class="btn btn-sm preset-tonal-surface"
					disabled={!canRunActions || checksRunning}
					onclick={onFreshRetriage}
					title="Clear cached audit/ACP session and re-triage from scratch"
				>
					<RotateCcw class="h-3.5 w-3.5" />
					<span>Fresh re-triage</span>
				</button>
			{/if}
			{#if triageRunning && activeTriageJobId && onCancelJob}
				<button
					type="button"
					class="btn btn-sm preset-tonal-error"
					onclick={() => onCancelJob(activeTriageJobId!)}
				>
					<Square class="h-3.5 w-3.5" />
					<span>Cancel triage</span>
				</button>
			{:else}
				<button
					type="button"
					class="btn btn-sm preset-filled-primary-500"
					disabled={!canRunActions || triageRunning}
					onclick={onRunTriage}
				>
					{#if triageRunning}
						<LoaderCircle class="h-3.5 w-3.5 animate-spin" />
						<span>Triaging...</span>
					{:else}
						<Play class="h-3.5 w-3.5" />
						<span>{recommendation ? 'Re-triage' : 'Run triage'}</span>
					{/if}
				</button>
			{/if}
		</div>
	</div>

	{#if recommendation?.source === 'deterministic' && acpChecks.length === 0}
		<div
			class="card border-warning-500/30 bg-warning-500/10 flex flex-wrap items-center justify-between gap-3 border p-4 text-sm"
		>
			<div class="flex min-w-0 items-start gap-2.5">
				<ShieldAlert class="text-warning-500 mt-0.5 h-4 w-4 shrink-0" />
				<p class="text-xs">
					<strong>Deterministic rejection — ACP did not run</strong> because one or more blocking
					static checks failed.
				</p>
			</div>
			{#if acpHref}
				<a href={acpHref} class="btn btn-sm preset-tonal-warning shrink-0">
					Open ACP tab to override or run ACP
				</a>
			{/if}
		</div>
	{/if}

	{#if project && project.warnings.length > 0}
		<StageCard title="Ari Warnings & Flags" description="Flags reported directly by Ari.">
			<div class="space-y-3">
				{#each project.warnings as w (w.id)}
					<div
						class="rounded-lg border p-4 {w.severity === 'danger'
							? 'border-error-500/40 bg-error-500/10'
							: 'border-warning-500/40 bg-warning-500/10'}"
					>
						<div class="flex items-start gap-2.5">
							{#if w.severity === 'danger'}
								<ShieldAlert class="text-error-500 mt-0.5 h-4 w-4 shrink-0" />
							{:else}
								<AlertTriangle class="text-warning-500 mt-0.5 h-4 w-4 shrink-0" />
							{/if}
							<div class="min-w-0 flex-1 space-y-1.5">
								<div class="text-sm font-semibold">{w.title}</div>
								<p class="text-surface-700-300 text-xs">{w.what}</p>
								{#if w.action}
									<p class="text-surface-500 text-xs">{w.action}</p>
								{/if}
								{#if w.matched.length > 0}
									<ul class="text-surface-600-400 list-disc space-y-0.5 pl-4 text-xs">
										{#each w.matched as m (`${m.key}-${m.value}`)}
											<li>
												<span class="font-medium">{m.key}:</span>
												{m.value}
											</li>
										{/each}
									</ul>
								{/if}
							</div>
						</div>
					</div>
				{/each}
			</div>
		</StageCard>
	{/if}

	<StageCard
		title="Static Checks"
		description="Automated checks run against the repository and submission metadata. Dismissals default to ACP's suggestion."
	>
		{#if !audit}
			<p class="text-surface-500 text-sm">
				No static checks have been recorded yet. Click Re-run checks or Run triage to generate an
				audit.
			</p>
		{:else}
			<div class="flex flex-wrap items-center gap-1.5">
				<button
					type="button"
					class="btn btn-sm rounded-full {filter === 'all'
						? 'preset-filled-primary-500'
						: 'preset-tonal-surface'}"
					onclick={() => (filter = 'all')}
				>
					All ({audit.checks.length})
				</button>
				<button
					type="button"
					class="btn btn-sm rounded-full {filter === 'issues'
						? 'preset-filled-primary-500'
						: 'preset-tonal-surface'}"
					onclick={() => (filter = 'issues')}
				>
					Issues ({counts.fail + counts.warn})
				</button>
				<button
					type="button"
					class="btn btn-sm rounded-full {filter === 'passed'
						? 'preset-filled-primary-500'
						: 'preset-tonal-surface'}"
					onclick={() => (filter = 'passed')}
				>
					Passed ({counts.pass})
				</button>
			</div>

			<div class="space-y-2">
				{#each visibleChecks as check (check.checkId)}
					{@const isOpen = Boolean(expanded[check.checkId])}
					{@const isIssue =
						check.status === 'fail' || check.status === 'error' || check.status === 'warn'}
					{@const hasEvidence = Boolean(check.evidence && check.evidence.length > 0)}
					{@const disposition = dispositionMap.get(check.checkId)}
					{@const eff = getEffectiveStaticDisposition(check.checkId, feedback, recommendation)}
					{@const dismissed = isIssue && eff.disposition === 'dismiss'}
					{@const savedComment = feedback.staticChecks[check.checkId]?.comment ?? ''}
					{@const commentOpen = openCommentKey === `static:${check.checkId}`}
					<div
						class="border-surface-200-800 rounded-lg border transition-opacity {dismissed
							? 'opacity-65'
							: ''}"
					>
						<div class="flex flex-wrap items-start justify-between gap-3 p-3.5">
							<button
								type="button"
								class="flex min-w-0 flex-1 items-start gap-2.5 text-left"
								onclick={() => (hasEvidence || disposition ? toggle(check.checkId) : undefined)}
							>
								{#if check.status === 'pass'}
									<CheckCircle2 class="text-success-500 mt-0.5 h-4 w-4 shrink-0" />
								{:else if check.status === 'warn'}
									<AlertTriangle class="text-warning-500 mt-0.5 h-4 w-4 shrink-0" />
								{:else if check.status === 'fail' || check.status === 'error'}
									<XCircle class="text-error-500 mt-0.5 h-4 w-4 shrink-0" />
								{:else}
									<MinusCircle class="text-surface-500 mt-0.5 h-4 w-4 shrink-0" />
								{/if}
								<div class="min-w-0 space-y-0.5">
									<div class="flex flex-wrap items-center gap-2">
										<span class="text-sm font-medium {dismissed ? 'line-through' : ''}">
											{check.title}
										</span>
										<span class="badge {statusTone(check.status)} text-[10px] uppercase">
											{check.status}
										</span>
										{#if check.severity === 'blocker'}
											<span class="badge preset-outlined-surface-200-800 text-[10px]">
												Blocker
											</span>
										{/if}
										{#if dismissed}
											<span class="badge preset-tonal-surface text-[10px]">
												{eff.source === 'acp' ? 'Dismissed (ACP)' : 'Dismissed'}
											</span>
										{/if}
									</div>
									<p class="text-surface-600-400 text-xs">{check.summary}</p>
									{#if savedComment}
										<p class="text-primary-400 mt-1 text-xs">Feedback: {savedComment}</p>
									{/if}
								</div>
							</button>

							<div class="flex shrink-0 items-center gap-1.5">
								{#if isIssue}
									<button
										type="button"
										class="btn btn-sm preset-tonal-surface h-7 px-2 text-xs"
										disabled={savingFeedback}
										onclick={() =>
											void commitStaticFeedback(check.checkId, {
												disposition: dismissed ? 'uphold' : 'dismiss'
											})}
										title={dismissed ? 'Restore flag' : 'Dismiss flag'}
									>
										{#if dismissed}
											<Eye class="h-3.5 w-3.5" />
											<span>Restore</span>
										{:else}
											<EyeOff class="h-3.5 w-3.5" />
											<span>Dismiss</span>
										{/if}
									</button>
								{/if}

								<button
									type="button"
									class="btn btn-sm h-7 px-2 text-xs {savedComment || commentOpen
										? 'preset-tonal-primary'
										: 'preset-tonal-surface'}"
									onclick={() => openCommentEditor('static', check.checkId)}
									title="Add feedback comment"
								>
									<MessageSquare class="h-3.5 w-3.5" />
									<span class="hidden sm:inline">Feedback</span>
								</button>

								{#if hasEvidence || disposition}
									<button
										type="button"
										class="text-surface-500 hover:text-surface-900-100 p-1"
										onclick={() => toggle(check.checkId)}
										aria-label={isOpen ? 'Collapse details' : 'Expand details'}
									>
										{#if isOpen}
											<ChevronUp class="h-4 w-4" />
										{:else}
											<ChevronDown class="h-4 w-4" />
										{/if}
									</button>
								{/if}
							</div>
						</div>

						{#if commentOpen}
							<div class="border-surface-200-800 space-y-2 border-t p-3 text-xs">
								<textarea
									rows="2"
									class="textarea text-xs"
									placeholder="Leave feedback for the ACP agent about this check..."
									bind:value={commentDraft}
								></textarea>
								<div class="flex justify-end gap-2">
									<button
										type="button"
										class="btn btn-sm preset-tonal-surface"
										onclick={() => (openCommentKey = null)}
									>
										Cancel
									</button>
									<button
										type="button"
										class="btn btn-sm preset-filled-primary-500"
										disabled={savingFeedback}
										onclick={() => void saveOpenComment('static', check.checkId)}
									>
										Save feedback
									</button>
								</div>
							</div>
						{/if}

						{#if isOpen}
							<div class="border-surface-200-800 space-y-3 border-t p-3.5 text-xs">
								{#if disposition}
									<div class="bg-surface-200-800/40 rounded-md p-2.5">
										<div class="flex items-center gap-1.5 font-medium">
											{#if recommendation?.source === 'deterministic'}
												<ShieldAlert class="h-3.5 w-3.5" />
												<span>Deterministic rejection</span>
											{:else}
												<Bot class="h-3.5 w-3.5" />
												<span>ACP {disposition.action === 'dismiss' ? 'dismissal' : 'note'}</span>
											{/if}
										</div>
										<p class="text-surface-600-400 mt-1">{disposition.reason}</p>
									</div>
								{/if}
								{#if check.evidence && check.evidence.length > 0}
									<div class="space-y-2">
										{#each check.evidence as ev, idx (`${check.checkId}-${idx}`)}
											<div>
												<div class="text-surface-500 mb-0.5 text-[11px]">{ev.label}</div>
												{#if ev.type === 'link'}
													<a
														href={ev.value}
														target="_blank"
														rel="noreferrer"
														class="text-primary-500 inline-flex items-center gap-1 hover:underline"
													>
														<span class="break-all">{ev.value}</span>
														<ExternalLink class="h-3 w-3 shrink-0" />
													</a>
												{:else if ev.type === 'code'}
													<pre
														class="bg-surface-950 text-surface-100 overflow-x-auto rounded-md p-2 font-mono text-[11px]">{ev.value}</pre>
												{:else}
													<p class="text-surface-700-300 break-words whitespace-pre-wrap">
														{ev.value}
													</p>
												{/if}
											</div>
										{/each}
									</div>
								{/if}
							</div>
						{/if}
					</div>
				{/each}
				{#if visibleChecks.length === 0}
					<p class="text-surface-500 py-4 text-center text-xs">
						No checks match this filter.
					</p>
				{/if}
			</div>
		{/if}
	</StageCard>

	{#if acpChecks.length > 0}
		<StageCard
			title="ACP Check Assessments"
			description="Subjective checks evaluated by the ACP agent during triage."
		>
			<div class="space-y-2">
				{#each acpChecks as item (item.checkId)}
					{@const eff = getEffectiveAcpDisposition(item.checkId, feedback)}
					{@const dismissed = eff.disposition === 'dismiss'}
					{@const savedComment = feedback.acpChecks[item.checkId]?.comment ?? ''}
					{@const commentOpen = openCommentKey === `acp:${item.checkId}`}
					<div
						class="border-surface-200-800 rounded-lg border p-3.5 text-xs transition-opacity {dismissed
							? 'opacity-65'
							: ''}"
					>
						<div class="flex flex-wrap items-start justify-between gap-2">
							<div class="min-w-0 flex-1 space-y-1">
								<div class="flex flex-wrap items-center gap-2">
									<span class="font-semibold {dismissed ? 'line-through' : ''}">
										{item.checkId}
									</span>
									<span class="badge {statusTone(item.status)} text-[10px] uppercase">
										{item.status}
									</span>
									{#if dismissed}
										<span class="badge preset-tonal-surface text-[10px]">Dismissed</span>
									{/if}
								</div>
								<p class="text-surface-700-300">{item.summary}</p>
								{#if savedComment}
									<p class="text-primary-400">Feedback: {savedComment}</p>
								{/if}
							</div>

							<div class="flex shrink-0 items-center gap-1.5">
								<button
									type="button"
									class="btn btn-sm preset-tonal-surface h-7 px-2 text-xs"
									disabled={savingFeedback}
									onclick={() =>
										void commitAcpFeedback(item.checkId, {
											disposition: dismissed ? 'uphold' : 'dismiss'
										})}
								>
									{#if dismissed}
										<Eye class="h-3.5 w-3.5" />
										<span>Restore</span>
									{:else}
										<EyeOff class="h-3.5 w-3.5" />
										<span>Dismiss</span>
									{/if}
								</button>
								<button
									type="button"
									class="btn btn-sm h-7 px-2 text-xs {savedComment || commentOpen
										? 'preset-tonal-primary'
										: 'preset-tonal-surface'}"
									onclick={() => openCommentEditor('acp', item.checkId)}
								>
									<MessageSquare class="h-3.5 w-3.5" />
									<span class="hidden sm:inline">Feedback</span>
								</button>
							</div>
						</div>

						{#if item.evidence && item.evidence.length > 0}
							<div class="border-surface-200-800/60 mt-2 space-y-1 border-t pt-2">
								{#each item.evidence as ev, idx (`${item.checkId}-ev-${idx}`)}
									<p class="text-surface-500">
										<span class="font-medium">{ev.label}:</span>
										{ev.value}
									</p>
								{/each}
							</div>
						{/if}

						{#if commentOpen}
							<div class="border-surface-200-800 mt-3 space-y-2 border-t pt-3">
								<textarea
									rows="2"
									class="textarea text-xs"
									placeholder="Leave feedback on this ACP check assessment..."
									bind:value={commentDraft}
								></textarea>
								<div class="flex justify-end gap-2">
									<button
										type="button"
										class="btn btn-sm preset-tonal-surface"
										onclick={() => (openCommentKey = null)}
									>
										Cancel
									</button>
									<button
										type="button"
										class="btn btn-sm preset-filled-primary-500"
										disabled={savingFeedback}
										onclick={() => void saveOpenComment('acp', item.checkId)}
									>
										Save feedback
									</button>
								</div>
							</div>
						{/if}
					</div>
				{/each}
			</div>
		</StageCard>
	{/if}
</div>
