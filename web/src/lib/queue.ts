import type { AriProject } from '@ash/shared';
import type { AriQueueRow, DaemonJobSummary } from './daemon-client';
import type { CoordinatorQueueItem } from './server/queue';

const DECIDED_ARI_STATUSES = new Set<string>([
	'approved',
	'changes',
	'rejected',
	'reverted',
	'withdrawn'
]);

/**
 * True when the human review is marked sent for the latest recommendation
 * (returns false if a newer reship recommendation arrived after `sent`).
 */
export function isReviewSentForLatest(
	humanReview: { status: string; updatedAt: string } | null | undefined,
	recommendation: { createdAt: string } | null | undefined
): boolean {
	if (!humanReview || humanReview.status !== 'sent') return false;
	if (!recommendation) return true;
	return humanReview.updatedAt >= recommendation.createdAt;
}

/**
 * True when Ari reports a project as already decided or closed.
 */
export function isAriProjectDecided(
	project: Pick<AriProject, 'state' | 'ship'>
): boolean {
	return Boolean(
		project.state.decided || project.state.closed || DECIDED_ARI_STATUSES.has(project.ship.status)
	);
}

export type QueueViewTab = 'my-holds' | 'my-triage' | 'ready' | 'untriaged' | 'all';
export type QueueSortOption = 'triage-ready' | 'oldest' | 'hours';
export type QueueFacetFilter =
	| 'all'
	| 'software'
	| 'hardware'
	| 'priority'
	| 'updates'
	| 'approved'
	| 'changes'
	| 'rejected'
	| 'blocker-fail'
	| 'static-fail'
	| 'checked-only';

export interface LiveAriProgramBatch {
	programSlug: string;
	ariBaseUrl: string;
	rows: AriQueueRow[];
}

export interface MergedQueueItem {
	programSlug: string;
	programName: string;
	projectId: string;
	title: string;
	author: string;
	authorSlackId: string | null;
	evidenceSeconds: number | null;
	track: 'software' | 'hardware' | null;
	ago: string | null;
	thumb: string | null;
	priority: boolean;
	isUpdate: boolean;
	ariClaim: { mine: boolean; byName: string } | null;
	ariUrl: string;
	ariOrder: number;
	inLiveAriQueue: boolean;
	coordinator: CoordinatorQueueItem | null;
	activeJob: DaemonJobSummary | null;
	triageState: 'triaging' | 'ready' | 'untriaged';
	isMyAriHold: boolean;
	isOtherAriHold: boolean;
	isMyTriage: boolean;
}

export interface QueueTabCounts {
	'my-holds': number;
	'my-triage': number;
	ready: number;
	untriaged: number;
	all: number;
}

export function formatHours(seconds: number | null | undefined): string {
	if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—';
	if (seconds < 3600) {
		const mins = Math.max(1, Math.round(seconds / 60));
		return `${mins}m`;
	}
	return `${(seconds / 3600).toFixed(1)}h`;
}

function keyOf(programSlug: string, projectId: string): string {
	return `${programSlug}\0${projectId}`;
}

export function mergeQueueItems(input: {
	liveBatches: readonly LiveAriProgramBatch[];
	coordinatorItems: readonly CoordinatorQueueItem[];
	jobs: readonly DaemonJobSummary[];
	programNames: Record<string, string>;
	defaultAriBaseUrl?: string;
}): MergedQueueItem[] {
	const baseDefault = (input.defaultAriBaseUrl || 'https://ari.hackclub.com').replace(/\/+$/, '');
	const coordMap = new Map<string, CoordinatorQueueItem>();
	for (const c of input.coordinatorItems) {
		coordMap.set(keyOf(c.programSlug, c.projectId), c);
	}

	const activeJobMap = new Map<string, DaemonJobSummary>();
	for (const j of input.jobs) {
		if (j.kind !== 'triage') continue;
		if (j.status !== 'queued' && j.status !== 'running') continue;
		activeJobMap.set(keyOf(j.programSlug, j.projectId), j);
	}

	const merged: MergedQueueItem[] = [];
	const seenKeys = new Set<string>();
	let order = 0;

	for (const batch of input.liveBatches) {
		const base = batch.ariBaseUrl.replace(/\/+$/, '') || baseDefault;
		const programName = input.programNames[batch.programSlug] ?? batch.programSlug;

		for (const row of batch.rows) {
			const k = keyOf(batch.programSlug, row.id);
			if (seenKeys.has(k)) continue;
			seenKeys.add(k);

			const coord = coordMap.get(k) ?? null;
			const activeJob = activeJobMap.get(k) ?? null;

			const isMyAriHold = Boolean(row.claim?.mine);
			const isOtherAriHold = Boolean(row.claim && !row.claim.mine);
			const isTriaging = Boolean(activeJob || coord?.lease);
			const sentForLatest = isReviewSentForLatest(
				coord?.humanReview ?? null,
				coord?.recommendation ?? null
			);
			const hasRec = Boolean(coord?.recommendation && !sentForLatest);
			const triageState: MergedQueueItem['triageState'] = isTriaging
				? 'triaging'
				: hasRec
					? 'ready'
					: 'untriaged';
			const isMyTriage = Boolean(activeJob || coord?.isMyTriage);

			merged.push({
				programSlug: batch.programSlug,
				programName,
				projectId: row.id,
				title: row.title,
				author: row.author,
				authorSlackId: row.authorSlackId,
				evidenceSeconds: row.evidenceSeconds,
				track: row.track,
				ago: row.ago,
				thumb: row.thumb,
				priority: row.priority,
				isUpdate: row.isUpdate,
				ariClaim: row.claim,
				ariUrl: `${base}/p/${encodeURIComponent(batch.programSlug)}/review/${encodeURIComponent(row.id)}`,
				ariOrder: order++,
				inLiveAriQueue: true,
				coordinator: coord,
				activeJob,
				triageState,
				isMyAriHold,
				isOtherAriHold,
				isMyTriage
			});
		}
	}

	// Include coordinator-only items with active triage/lease/recommendation not yet sent.
	let fallbackOrder = 100_000;
	for (const coord of input.coordinatorItems) {
		const k = keyOf(coord.programSlug, coord.projectId);
		if (seenKeys.has(k)) continue;
		if (isReviewSentForLatest(coord.humanReview, coord.recommendation)) continue;
		const activeJob = activeJobMap.get(k) ?? null;
		if (!coord.isMyTriage && !coord.lease && !activeJob) continue;

		seenKeys.add(k);
		const programName = input.programNames[coord.programSlug] ?? coord.programSlug;
		const isTriaging = Boolean(activeJob || coord.lease);
		const hasRec = Boolean(coord.recommendation);

		merged.push({
			programSlug: coord.programSlug,
			programName,
			projectId: coord.projectId,
			title: coord.title || coord.projectId,
			author: coord.author || 'Unknown maker',
			authorSlackId: null,
			evidenceSeconds: coord.evidenceSeconds,
			track: null,
			ago: null,
			thumb: null,
			priority: false,
			isUpdate: false,
			ariClaim: null,
			ariUrl: `${baseDefault}/p/${encodeURIComponent(coord.programSlug)}/review/${encodeURIComponent(coord.projectId)}`,
			ariOrder: fallbackOrder++,
			inLiveAriQueue: false,
			coordinator: coord,
			activeJob,
			triageState: isTriaging ? 'triaging' : hasRec ? 'ready' : 'untriaged',
			isMyAriHold: false,
			isOtherAriHold: false,
			isMyTriage: Boolean(activeJob || coord.isMyTriage)
		});
	}

	return merged;
}

export function resolveDefaultViewTab(items: readonly MergedQueueItem[]): QueueViewTab {
	if (items.some((item) => item.isMyAriHold)) return 'my-holds';
	if (items.some((item) => item.isMyTriage)) return 'my-triage';
	return 'all';
}

export function countQueueTabs(items: readonly MergedQueueItem[]): QueueTabCounts {
	const counts: QueueTabCounts = {
		'my-holds': 0,
		'my-triage': 0,
		ready: 0,
		untriaged: 0,
		all: items.length
	};
	for (const item of items) {
		if (item.isMyAriHold) counts['my-holds'] += 1;
		if (item.isMyTriage) counts['my-triage'] += 1;
		if (item.triageState === 'ready') counts.ready += 1;
		if (item.triageState === 'untriaged') counts.untriaged += 1;
	}
	return counts;
}

const TRIAGE_SORT_RANK: Record<MergedQueueItem['triageState'], number> = {
	ready: 0,
	triaging: 1,
	untriaged: 2
};

export interface QueueFilterOptions {
	view: QueueViewTab;
	search: string;
	program: string;
	facet: QueueFacetFilter;
	hideOthersHolds: boolean;
	sort: QueueSortOption;
}

export function filterAndSortQueueItems(
	items: readonly MergedQueueItem[],
	opts: QueueFilterOptions
): MergedQueueItem[] {
	const q = opts.search.trim().toLowerCase();

	const filtered = items.filter((item) => {
		if (opts.view === 'my-holds' && !item.isMyAriHold) return false;
		if (opts.view === 'my-triage' && !item.isMyTriage) return false;
		if (opts.view === 'ready' && item.triageState !== 'ready') return false;
		if (opts.view === 'untriaged' && item.triageState !== 'untriaged') return false;

		if (opts.program !== 'all' && item.programSlug !== opts.program) return false;
		if (opts.hideOthersHolds && item.isOtherAriHold) return false;

		if (opts.facet === 'software' && item.track !== 'software') return false;
		if (opts.facet === 'hardware' && item.track !== 'hardware') return false;
		if (opts.facet === 'priority' && !item.priority) return false;
		if (opts.facet === 'updates' && !item.isUpdate) return false;
		if (
			(opts.facet === 'approved' || opts.facet === 'changes' || opts.facet === 'rejected') &&
			item.coordinator?.recommendation?.decision !== opts.facet
		) {
			return false;
		}
		if (opts.facet === 'blocker-fail' && !(item.coordinator?.audit?.blockerFailCount)) {
			return false;
		}
		if (
			opts.facet === 'static-fail' &&
			!(item.coordinator?.audit && item.coordinator.audit.failCount > 0)
		) {
			return false;
		}
		if (
			opts.facet === 'checked-only' &&
			(!item.coordinator?.audit || Boolean(item.coordinator?.recommendation))
		) {
			return false;
		}

		if (q) {
			const haystack = [
				item.title,
				item.author,
				item.authorSlackId ?? '',
				item.projectId,
				item.programName,
				item.programSlug
			]
				.join(' ')
				.toLowerCase();
			if (!haystack.includes(q)) return false;
		}

		return true;
	});

	filtered.sort((a, b) => {
		if (opts.sort === 'hours') {
			const diff = (b.evidenceSeconds ?? -1) - (a.evidenceSeconds ?? -1);
			if (diff !== 0) return diff;
			return a.ariOrder - b.ariOrder;
		}

		if (opts.sort === 'oldest') {
			return a.ariOrder - b.ariOrder;
		}

		// Default: 'triage-ready' — ready -> triaging -> untriaged, prioritizing mine, then oldest.
		const rankDiff = TRIAGE_SORT_RANK[a.triageState] - TRIAGE_SORT_RANK[b.triageState];
		if (rankDiff !== 0) return rankDiff;
		const mineA = a.isMyAriHold || a.isMyTriage ? 0 : 1;
		const mineB = b.isMyAriHold || b.isMyTriage ? 0 : 1;
		if (mineA !== mineB) return mineA - mineB;
		return a.ariOrder - b.ariOrder;
	});

	return filtered;
}
