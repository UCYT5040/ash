<script lang="ts">
	import { onMount } from 'svelte';
	import { Activity, LoaderCircle, ShieldCheck } from '@lucide/svelte';
	import { invalidateAll, replaceState } from '$app/navigation';
	import { page } from '$app/state';
	import ActiveJobsPanel from '#lib/components/ActiveJobsPanel.svelte';
	import LocalDaemonBanner from '#lib/components/queue/LocalDaemonBanner.svelte';
	import QueueRow from '#lib/components/queue/QueueRow.svelte';
	import QueueToolbar from '#lib/components/queue/QueueToolbar.svelte';
	import {
		cancelDaemonJob,
		checkDaemonHealth,
		DaemonClientError,
		getAriPrograms,
		getAriProject,
		getAriQueue,
		getDaemonStatus,
		listDaemonJobs,
		startCheckJob,
		startTriageJob,
		subscribeDaemonEvents,
		type AriQueueRow,
		type DaemonJobSummary
	} from '#lib/daemon-client';
	import {
		countQueueTabs,
		filterAndSortQueueItems,
		isAriProjectDecided,
		isReviewSentForLatest,
		mergeQueueItems,
		resolveDefaultViewTab,
		type LiveAriProgramBatch,
		type MergedQueueItem,
		type QueueFacetFilter,
		type QueueSortOption,
		type QueueViewTab
	} from '#lib/queue';
	import { toaster } from '#lib/toaster';
	import type { PageProps } from './$types';

	interface ActiveDaemonConnection {
		daemonId: string;
		daemonUrl: string;
		daemonToken: string;
		enrolledPrograms: string[];
		ariBaseUrl: string;
	}

	interface ProgramPaginationState {
		rows: AriQueueRow[];
		total: number;
		pagesLoaded: number;
		ariBaseUrl: string;
	}

	const INITIAL_PAGES_PER_PROGRAM = 3;
	const VALID_VIEWS = new Set<QueueViewTab>([
		'my-holds',
		'my-triage',
		'ready',
		'untriaged',
		'all'
	]);
	const VALID_SORTS = new Set<QueueSortOption>(['triage-ready', 'oldest', 'hours']);
	const VALID_FACETS = new Set<QueueFacetFilter>([
		'all',
		'software',
		'hardware',
		'priority',
		'updates',
		'approved',
		'changes',
		'rejected',
		'blocker-fail',
		'static-fail',
		'checked-only'
	]);

	let { data }: PageProps = $props();

	function parseInitialView(): QueueViewTab | null {
		const raw = page.url.searchParams.get('view') as QueueViewTab | null;
		return raw && VALID_VIEWS.has(raw) ? raw : null;
	}

	function parseInitialSort(): QueueSortOption {
		const raw = page.url.searchParams.get('sort') as QueueSortOption | null;
		return raw && VALID_SORTS.has(raw) ? raw : 'triage-ready';
	}

	function parseInitialFacet(): QueueFacetFilter {
		const raw = page.url.searchParams.get('facet') as QueueFacetFilter | null;
		return raw && VALID_FACETS.has(raw) ? raw : 'all';
	}

	let connecting = $state(true);
	let loadingQueue = $state(false);
	let loadingMore = $state(false);
	let daemon = $state<ActiveDaemonConnection | null>(null);
	let jobs = $state<DaemonJobSummary[]>([]);
	let programState = $state<Record<string, ProgramPaginationState>>({});
	let localProgramNames = $state<Record<string, string>>({});
	let startingKeys = $state<Record<string, boolean>>({});
	let checkingKeys = $state<Record<string, boolean>>({});
	let checkingAll = $state(false);
	let markingKeys = $state<Record<string, boolean>>({});
	const reconcileCheckedKeys = new Set<string>();
	let showJobsPanel = $state(false);
	let queueError = $state<string | null>(null);

	const activeJobCount = $derived(
		jobs.filter((j) => j.status === 'queued' || j.status === 'running').length
	);

	let view = $state<QueueViewTab>(parseInitialView() ?? 'all');
	let userPickedView = $state(parseInitialView() !== null);
	let defaultApplied = $state(false);

	let search = $state(page.url.searchParams.get('q') ?? '');
	let program = $state(page.url.searchParams.get('program') ?? 'all');
	let facet = $state<QueueFacetFilter>(parseInitialFacet());
	let sort = $state<QueueSortOption>(parseInitialSort());
	let hideOthersHolds = $state(page.url.searchParams.get('hideOthers') === '1');

	let unsubscribeSse: (() => void) | null = null;
	let mounted = false;

	const programNames = $derived({
		...data.programNames,
		...localProgramNames
	});

	const liveBatches = $derived<LiveAriProgramBatch[]>(
		Object.entries(programState).map(([programSlug, st]) => ({
			programSlug,
			ariBaseUrl: st.ariBaseUrl,
			rows: st.rows
		}))
	);

	const mergedItems = $derived(
		mergeQueueItems({
			liveBatches,
			coordinatorItems: data.coordinatorItems,
			jobs,
			programNames,
			defaultAriBaseUrl: daemon?.ariBaseUrl || 'https://ari.hackclub.com'
		})
	);

	const counts = $derived(countQueueTabs(mergedItems));

	const visibleItems = $derived(
		filterAndSortQueueItems(mergedItems, {
			view,
			search,
			program,
			facet,
			hideOthersHolds,
			sort
		})
	);

	const programOptions = $derived.by(() => {
		const ids = new Set<string>();
		for (const slug of daemon?.enrolledPrograms ?? data.fallbackEnrolledPrograms) ids.add(slug);
		for (const item of mergedItems) ids.add(item.programSlug);
		return [...ids]
			.map((id) => ({ id, name: programNames[id] ?? id }))
			.sort((a, b) => a.name.localeCompare(b.name));
	});

	const hasMorePages = $derived(
		Object.values(programState).some((st) => st.rows.length < st.total)
	);

	function syncUrlParams() {
		if (!mounted) return;
		const params = new URLSearchParams();
		if (userPickedView) params.set('view', view);
		if (search.trim()) params.set('q', search.trim());
		if (program !== 'all') params.set('program', program);
		if (facet !== 'all') params.set('facet', facet);
		if (sort !== 'triage-ready') params.set('sort', sort);
		if (hideOthersHolds) params.set('hideOthers', '1');
		const qs = params.toString();
		replaceState(qs ? `/dashboard/queue?${qs}` : '/dashboard/queue', {});
	}

	function applySmartDefault() {
		if (userPickedView || defaultApplied) return;
		view = resolveDefaultViewTab(mergedItems);
		defaultApplied = true;
	}

	async function syncProgramNamesToServer(names: Record<string, string>) {
		if (Object.keys(names).length === 0) return;
		try {
			const fd = new FormData();
			fd.set('programNamesJson', JSON.stringify(names));
			await fetch('?/syncProgramNames', {
				method: 'POST',
				body: fd,
				headers: { 'x-sveltekit-action': 'true' }
			});
		} catch {
			// Best-effort cache refresh.
		}
	}

	function attachSse(conn: ActiveDaemonConnection) {
		unsubscribeSse?.();
		unsubscribeSse = subscribeDaemonEvents(conn.daemonUrl, conn.daemonToken, {
			onJob(job) {
				const rest = jobs.filter((j) => j.id !== job.id);
				jobs = [job, ...rest];
				if (job.status === 'completed' || job.status === 'failed' || job.status === 'skipped') {
					void invalidateAll();
					if (job.status === 'failed' && job.error) {
						toaster.error({
							title:
								job.kind === 'check'
									? `Static checks failed (${job.projectId})`
									: `Triage failed (${job.projectId})`,
							description: job.error
						});
					} else if (job.status === 'completed') {
						toaster.success({
							title:
								job.kind === 'check'
									? `Static checks finished (${job.projectId})`
									: `Triage finished (${job.projectId})`,
							description:
								job.summary ??
								(job.kind === 'check' ? 'Static checks completed.' : 'Recommendation is ready.')
						});
					}
				}
			},
			onCoordinatorEvent() {
				void invalidateAll();
			}
		});
	}

	async function fetchProgramInitialPages(
		conn: ActiveDaemonConnection,
		slug: string
	): Promise<ProgramPaginationState> {
		const collected: AriQueueRow[] = [];
		const seen = new Set<string>();
		let total = 0;
		let pagesLoaded = 0;
		let ariBaseUrl = conn.ariBaseUrl;

		for (let p = 1; p <= INITIAL_PAGES_PER_PROGRAM; p++) {
			const res = await getAriQueue(conn.daemonUrl, conn.daemonToken, {
				program: slug,
				page: p,
				sort: 'oldest'
			});
			ariBaseUrl = res.ariBaseUrl || ariBaseUrl;
			total = res.queue.total;
			pagesLoaded = p;

			let added = 0;
			for (const row of res.queue.rows) {
				if (seen.has(row.id)) continue;
				seen.add(row.id);
				collected.push(row);
				added += 1;
			}
			if (added === 0 || collected.length >= total) break;
		}

		return { rows: collected, total, pagesLoaded, ariBaseUrl };
	}

	async function reconcileMissingCoordinatorItems(
		conn: ActiveDaemonConnection,
		loadedState: Record<string, ProgramPaginationState>
	) {
		const loadedPrograms = new Set(Object.keys(loadedState));
		if (loadedPrograms.size === 0) return;

		const liveKeys = new Set<string>();
		for (const [slug, st] of Object.entries(loadedState)) {
			for (const row of st.rows) liveKeys.add(`${slug}\0${row.id}`);
		}
		const activeJobKeys = new Set<string>();
		for (const j of jobs) {
			if (j.status === 'queued' || j.status === 'running') {
				activeJobKeys.add(`${j.programSlug}\0${j.projectId}`);
			}
		}

		const candidates = data.coordinatorItems
			.filter((c) => {
				const key = `${c.programSlug}\0${c.projectId}`;
				if (!loadedPrograms.has(c.programSlug)) return false;
				if (liveKeys.has(key)) return false;
				if (activeJobKeys.has(key)) return false;
				if (reconcileCheckedKeys.has(key)) return false;
				if (isReviewSentForLatest(c.humanReview, c.recommendation)) return false;
				return Boolean(c.isMyTriage || c.lease || c.claim?.isMine);
			})
			.slice(0, 15);

		if (candidates.length === 0) return;
		for (const c of candidates) {
			reconcileCheckedKeys.add(`${c.programSlug}\0${c.projectId}`);
		}

		const decidedItems: Array<{
			programSlug: string;
			projectId: string;
			decision?: 'approved' | 'changes' | 'rejected';
			decidedAt?: string | null;
			projectTitle?: string | null;
			source: 'auto_reconcile';
		}> = [];

		let cursor = 0;
		const workers = Array.from({ length: Math.min(4, candidates.length) }, async () => {
			while (true) {
				const idx = cursor++;
				if (idx >= candidates.length) break;
				const c = candidates[idx]!;
				try {
					const res = await getAriProject(
						conn.daemonUrl,
						conn.daemonToken,
						c.programSlug,
						c.projectId
					);
					const proj = res.project;
					if (!isAriProjectDecided(proj)) continue;
					const statusDec =
						proj.ship.status === 'approved' ||
						proj.ship.status === 'changes' ||
						proj.ship.status === 'rejected'
							? proj.ship.status
							: undefined;
					decidedItems.push({
						programSlug: c.programSlug,
						projectId: c.projectId,
						decision: proj.recorded?.decision ?? statusDec,
						decidedAt: proj.recorded?.decidedAt ?? null,
						projectTitle: proj.ship.title,
						source: 'auto_reconcile'
					});
				} catch {
					// Skip unreachable items silently.
				}
			}
		});
		await Promise.all(workers);

		if (decidedItems.length === 0) return;
		try {
			const fd = new FormData();
			fd.set('itemsJson', JSON.stringify(decidedItems));
			const res = await fetch('?/reconcileSubmitted', {
				method: 'POST',
				body: fd,
				headers: { 'x-sveltekit-action': 'true' }
			});
			if (res.ok) {
				await invalidateAll();
				toaster.info({
					title: `Synced ${decidedItems.length} submitted review${decidedItems.length === 1 ? '' : 's'} from Ari`
				});
			}
		} catch {
			// Best-effort sync.
		}
	}

	async function handleMarkSubmitted(item: MergedQueueItem) {
		const key = `${item.programSlug}:${item.projectId}`;
		markingKeys = { ...markingKeys, [key]: true };
		try {
			const fd = new FormData();
			fd.set(
				'itemsJson',
				JSON.stringify([
					{
						programSlug: item.programSlug,
						projectId: item.projectId,
						decision: item.coordinator?.recommendation?.decision,
						projectTitle: item.title,
						source: 'manual'
					}
				])
			);
			const res = await fetch('?/reconcileSubmitted', {
				method: 'POST',
				body: fd,
				headers: { 'x-sveltekit-action': 'true' }
			});
			if (!res.ok) {
				toaster.error({ title: 'Could not mark review as submitted' });
				return;
			}
			await invalidateAll();
			toaster.success({ title: 'Marked as submitted' });
		} catch (err) {
			toaster.error({
				title: 'Could not mark review as submitted',
				description: err instanceof Error ? err.message : String(err)
			});
		} finally {
			const next = { ...markingKeys };
			delete next[key];
			markingKeys = next;
		}
	}

	async function refreshLiveQueue(conn: ActiveDaemonConnection | null = daemon, clearReconcile = false) {
		if (!conn) return;
		if (clearReconcile) reconcileCheckedKeys.clear();
		loadingQueue = true;
		queueError = null;
		try {
			const [programsRes, jobsRes] = await Promise.all([
				getAriPrograms(conn.daemonUrl, conn.daemonToken).catch(() => null),
				listDaemonJobs(conn.daemonUrl, conn.daemonToken).catch(() => ({ jobs: [] }))
			]);
			jobs = jobsRes.jobs;

			if (programsRes) {
				const names: Record<string, string> = {};
				for (const p of programsRes.programs) {
					if (p.id && p.name) names[p.id] = p.name;
				}
				localProgramNames = { ...localProgramNames, ...names };
				void syncProgramNamesToServer(names);
			}

			const enrolled = conn.enrolledPrograms;
			const results = await Promise.all(
				enrolled.map(async (slug) => {
					const st = await fetchProgramInitialPages(conn, slug);
					return [slug, st] as const;
				})
			);
			const nextState: Record<string, ProgramPaginationState> = {};
			for (const [slug, st] of results) {
				nextState[slug] = st;
			}
			programState = nextState;
			applySmartDefault();
			void reconcileMissingCoordinatorItems(conn, nextState);
		} catch (err) {
			queueError =
				err instanceof DaemonClientError
					? err.message
					: err instanceof Error
						? err.message
						: String(err);
		} finally {
			loadingQueue = false;
		}
	}

	async function connectAndLoad() {
		connecting = true;
		queueError = null;
		unsubscribeSse?.();
		unsubscribeSse = null;

		let found: ActiveDaemonConnection | null = null;
		for (const link of data.daemonLinks) {
			try {
				await checkDaemonHealth(link.daemonUrl, AbortSignal.timeout(1500));
				const status = await getDaemonStatus(
					link.daemonUrl,
					link.daemonToken,
					AbortSignal.timeout(2500)
				);
				found = {
					daemonId: status.daemonId ?? link.daemonId,
					daemonUrl: link.daemonUrl,
					daemonToken: link.daemonToken,
					enrolledPrograms: status.resolved.daemon.enrolledPrograms,
					ariBaseUrl: status.resolved.ariBaseUrl
				};
				break;
			} catch {
				// Try next saved daemon link.
			}
		}

		daemon = found;
		connecting = false;

		if (found) {
			attachSse(found);
			await refreshLiveQueue(found);
		} else {
			applySmartDefault();
		}
	}

	async function handleLoadMore() {
		if (!daemon || loadingMore) return;
		loadingMore = true;
		try {
			const entries = Object.entries(programState).filter(([, st]) => st.rows.length < st.total);
			const updates = await Promise.all(
				entries.map(async ([slug, st]) => {
					const nextPage = st.pagesLoaded + 1;
					const res = await getAriQueue(daemon!.daemonUrl, daemon!.daemonToken, {
						program: slug,
						page: nextPage,
						sort: 'oldest'
					});
					const seen = new Set(st.rows.map((r) => r.id));
					const mergedRows = [...st.rows];
					for (const row of res.queue.rows) {
						if (!seen.has(row.id)) {
							seen.add(row.id);
							mergedRows.push(row);
						}
					}
					return [
						slug,
						{
							rows: mergedRows,
							total: res.queue.total,
							pagesLoaded: nextPage,
							ariBaseUrl: res.ariBaseUrl || st.ariBaseUrl
						}
					] as const;
				})
			);
			const nextState = { ...programState };
			for (const [slug, st] of updates) nextState[slug] = st;
			programState = nextState;
		} catch (err) {
			toaster.error({
				title: 'Could not load more submissions',
				description: err instanceof Error ? err.message : String(err)
			});
		} finally {
			loadingMore = false;
		}
	}

	async function handleRunChecks(item: MergedQueueItem) {
		if (!daemon) return;
		const key = `${item.programSlug}:${item.projectId}`;
		checkingKeys = { ...checkingKeys, [key]: true };
		try {
			const res = await startCheckJob(daemon.daemonUrl, daemon.daemonToken, {
				programSlug: item.programSlug,
				projectId: item.projectId
			});
			jobs = [res.job, ...jobs.filter((j) => j.id !== res.job.id)];
			toaster.success({
				title: 'Static checks started',
				description: `Running static checks (without ACP) for ${item.title}.`
			});
		} catch (err) {
			toaster.error({
				title: 'Could not start static checks',
				description: err instanceof Error ? err.message : String(err)
			});
		} finally {
			const next = { ...checkingKeys };
			delete next[key];
			checkingKeys = next;
		}
	}

	async function handleRunAllChecks() {
		if (!daemon || checkingAll) return;
		const targets = visibleItems.filter((item) => {
			if (!item.inLiveAriQueue) return false;
			return !jobs.some(
				(j) =>
					(j.status === 'queued' || j.status === 'running') &&
					j.programSlug === item.programSlug &&
					j.projectId === item.projectId
			);
		});
		if (targets.length === 0) {
			toaster.info({ title: 'No eligible submissions to check' });
			return;
		}
		checkingAll = true;
		let started = 0;
		try {
			for (const item of targets) {
				try {
					const res = await startCheckJob(daemon.daemonUrl, daemon.daemonToken, {
						programSlug: item.programSlug,
						projectId: item.projectId
					});
					jobs = [res.job, ...jobs.filter((j) => j.id !== res.job.id)];
					started += 1;
				} catch {
					// Keep queueing remaining items.
				}
			}
			toaster.success({
				title: `Queued static checks for ${started} project${started === 1 ? '' : 's'}`,
				description: 'ACP triage will not run for these jobs.'
			});
		} finally {
			checkingAll = false;
		}
	}

	async function handleTriage(item: MergedQueueItem) {
		if (!daemon) return;
		const key = `${item.programSlug}:${item.projectId}`;
		startingKeys = { ...startingKeys, [key]: true };
		try {
			const res = await startTriageJob(daemon.daemonUrl, daemon.daemonToken, {
				programSlug: item.programSlug,
				projectId: item.projectId
			});
			jobs = [res.job, ...jobs.filter((j) => j.id !== res.job.id)];
			toaster.success({
				title: 'Triage started',
				description: `Running ASH triage for ${item.title}.`
			});
		} catch (err) {
			toaster.error({
				title: 'Could not start triage',
				description: err instanceof Error ? err.message : String(err)
			});
		} finally {
			const next = { ...startingKeys };
			delete next[key];
			startingKeys = next;
		}
	}

	async function handleCancelJob(jobId: string) {
		if (!daemon) return;
		try {
			const res = await cancelDaemonJob(daemon.daemonUrl, daemon.daemonToken, jobId);
			jobs = jobs.map((j) => (j.id === res.job.id ? res.job : j));
			toaster.info({ title: 'Job cancelled' });
		} catch (err) {
			toaster.error({
				title: 'Could not cancel job',
				description: err instanceof Error ? err.message : String(err)
			});
		}
	}

	async function refreshDaemonJobs() {
		if (!daemon) return;
		try {
			const res = await listDaemonJobs(daemon.daemonUrl, daemon.daemonToken);
			jobs = res.jobs;
		} catch {
			// Ignore transient error.
		}
	}

	onMount(() => {
		mounted = true;
		void connectAndLoad();
		return () => {
			unsubscribeSse?.();
		};
	});
</script>

<div class="space-y-6">
	<header class="flex flex-wrap items-start justify-between gap-3">
		<div class="space-y-1">
			<h1 class="text-2xl font-bold tracking-tight">Queue</h1>
			<p class="text-surface-600-400 text-sm">
				Live Ari submissions merged with ASH triage status and team leases across your enrolled
				programs.
			</p>
		</div>
		{#if daemon}
			<div class="flex flex-wrap items-center gap-2">
				<button
					type="button"
					class="btn btn-sm preset-tonal-surface"
					disabled={checkingAll || visibleItems.length === 0}
					onclick={() => void handleRunAllChecks()}
					title="Run static checks (including Gemini Decisions) without ACP for all visible projects"
				>
					{#if checkingAll}
						<LoaderCircle class="h-3.5 w-3.5 animate-spin" />
					{:else}
						<ShieldCheck class="h-3.5 w-3.5" />
					{/if}
					<span>Run static checks</span>
				</button>
				<button
					type="button"
					class="btn btn-sm {activeJobCount > 0
						? 'preset-tonal-primary'
						: 'preset-tonal-surface'}"
					onclick={() => (showJobsPanel = !showJobsPanel)}
				>
					{#if activeJobCount > 0}
						<span class="bg-primary-500 h-2 w-2 animate-pulse rounded-full"></span>
					{:else}
						<Activity class="h-3.5 w-3.5" />
					{/if}
					<span>
						{activeJobCount > 0
							? `${activeJobCount} active job${activeJobCount === 1 ? '' : 's'}`
							: 'Jobs'}
					</span>
				</button>
			</div>
		{/if}
	</header>

	{#if showJobsPanel && daemon}
		<div class="card preset-filled-surface-100-900 border-surface-200-800 border p-4">
			<ActiveJobsPanel
				{jobs}
				connected={Boolean(daemon)}
				{programNames}
				compact={true}
				onCancelJob={handleCancelJob}
				onRefresh={() => void refreshDaemonJobs()}
			/>
		</div>
	{/if}

	<LocalDaemonBanner
		connectedDaemon={daemon
			? {
					daemonId: daemon.daemonId,
					daemonUrl: daemon.daemonUrl,
					enrolledCount: daemon.enrolledPrograms.length
				}
			: null}
		{connecting}
		refreshing={loadingQueue}
		hasRegisteredDaemons={data.hasRegisteredDaemons}
		hasSavedLinks={data.daemonLinks.length > 0}
		onRetry={() => void connectAndLoad()}
		onRefresh={() => void refreshLiveQueue(daemon, true)}
		onConnected={() => void connectAndLoad()}
	/>

	<QueueToolbar
		{view}
		{counts}
		{search}
		{program}
		{programOptions}
		{facet}
		{sort}
		{hideOthersHolds}
		onViewChange={(next) => {
			view = next;
			userPickedView = true;
			syncUrlParams();
		}}
		onSearchChange={(next) => {
			search = next;
			syncUrlParams();
		}}
		onProgramChange={(next) => {
			program = next;
			syncUrlParams();
		}}
		onFacetChange={(next) => {
			facet = next;
			syncUrlParams();
		}}
		onSortChange={(next) => {
			sort = next;
			syncUrlParams();
		}}
		onHideOthersHoldsChange={(next) => {
			hideOthersHolds = next;
			syncUrlParams();
		}}
	/>

	{#if queueError}
		<p class="text-error-500 text-sm">{queueError}</p>
	{/if}

	{#if loadingQueue && mergedItems.length === 0}
		<div class="space-y-2.5">
			{#each [1, 2, 3, 4, 5] as n (n)}
				<div
					class="border-surface-200-800 bg-surface-100-900/50 flex items-center gap-3 rounded-lg border p-3"
				>
					<div class="placeholder h-11 w-16 shrink-0 animate-pulse rounded-md"></div>
					<div class="min-w-0 flex-1 space-y-2">
						<div class="placeholder h-4 w-2/5 animate-pulse"></div>
						<div class="placeholder h-3 w-3/5 animate-pulse"></div>
					</div>
					<div class="placeholder h-7 w-24 shrink-0 animate-pulse rounded-full"></div>
				</div>
			{/each}
		</div>
	{:else if visibleItems.length === 0}
		<p class="text-surface-500 py-8 text-center text-sm">
			{#if daemon && daemon.enrolledPrograms.length === 0}
				No programs are enrolled on this daemon yet.
			{:else if search.trim() || program !== 'all' || facet !== 'all' || hideOthersHolds}
				No submissions match the current filters.
			{:else if view === 'my-holds'}
				You have no active Ari holds.
			{:else if view === 'my-triage'}
				You have no active or ready triage items.
			{:else}
				The queue is empty.
			{/if}
		</p>
	{:else}
		<div class="space-y-2">
			{#each visibleItems as item (`${item.programSlug}:${item.projectId}`)}
				<QueueRow
					{item}
					canTriage={Boolean(daemon)}
					checksStarting={Boolean(checkingKeys[`${item.programSlug}:${item.projectId}`])}
					triageStarting={Boolean(startingKeys[`${item.programSlug}:${item.projectId}`])}
					markingSubmitted={Boolean(markingKeys[`${item.programSlug}:${item.projectId}`])}
					onRunChecks={(row) => void handleRunChecks(row)}
					onTriage={(row) => void handleTriage(row)}
					onMarkSubmitted={(row) => void handleMarkSubmitted(row)}
				/>
			{/each}
		</div>

		{#if hasMorePages}
			<div class="flex justify-center pt-2">
				<button
					type="button"
					class="btn preset-tonal-surface"
					onclick={() => void handleLoadMore()}
					disabled={loadingMore}
				>
					{#if loadingMore}
						<LoaderCircle class="h-4 w-4 animate-spin" />
						<span>Loading more...</span>
					{:else}
						<span>Load more from Ari</span>
					{/if}
				</button>
			</div>
		{/if}
	{/if}
</div>
