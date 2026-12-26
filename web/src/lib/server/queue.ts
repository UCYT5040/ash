import { eq } from 'drizzle-orm';
import { isReviewSentForLatest } from '../queue';
import type { CoordinatorDb } from './db';
import {
	acpSessions,
	audits,
	daemonLeases,
	daemons,
	humanReviews,
	programNames,
	recommendations,
	reviewerClaims,
	user
} from './db/schema';
import { listUserDaemonLinks, type UserDaemonLink } from './onboarding';

const TERMINAL_LEASE_STATUSES = new Set(['released', 'expired', 'completed']);

export interface CoordinatorQueueItem {
	programSlug: string;
	projectId: string;
	title: string | null;
	author: string | null;
	evidenceSeconds: number | null;
	lease: {
		daemonId: string;
		reviewerId: string;
		reviewerName: string;
		isMine: boolean;
		status: string;
		expiresAt: string;
	} | null;
	claim: {
		reviewerId: string;
		reviewerName: string;
		isMine: boolean;
		claimedAt: string;
	} | null;
	audit: {
		auditedAt: string;
		auditedBy: string;
		passCount: number;
		warnCount: number;
		failCount: number;
		blockerFailCount: number;
		errorCount: number;
		failedBlockerIds: string[];
	} | null;
	recommendation: {
		recommendationId: string;
		decision: 'approved' | 'changes' | 'rejected';
		confidence: number | null;
		summary: string;
		demoExpectation: string;
		createdAt: string;
		ownerReviewerId: string | null;
		ownerName: string | null;
		isMine: boolean;
	} | null;
	humanReview: {
		status: string;
		finalDecision: string | null;
		updatedAt: string;
	} | null;
	isMyTriage: boolean;
}

export interface QueueServerData {
	daemonLinks: UserDaemonLink[];
	hasRegisteredDaemons: boolean;
	fallbackEnrolledPrograms: string[];
	programNames: Record<string, string>;
	coordinatorItems: CoordinatorQueueItem[];
}

function itemKey(programSlug: string, projectId: string): string {
	return `${programSlug}\0${projectId}`;
}

export function loadQueueServerData(
	db: CoordinatorDb,
	userId: string,
	reviewerId: string,
	now: Date = new Date()
): QueueServerData {
	const daemonLinks = listUserDaemonLinks(db, userId);

	const myDaemons = db.select().from(daemons).where(eq(daemons.reviewerId, reviewerId)).all();
	const fallbackEnrolledSet = new Set<string>();
	for (const d of myDaemons) {
		try {
			const parsed = JSON.parse(d.programsJson) as unknown;
			if (Array.isArray(parsed)) {
				for (const p of parsed) {
					if (typeof p === 'string' && p.trim()) fallbackEnrolledSet.add(p.trim());
				}
			}
		} catch {
			// ignore malformed JSON
		}
	}

	const programNameMap: Record<string, string> = {};
	for (const row of db.select().from(programNames).all()) {
		programNameMap[row.programId] = row.name;
	}

	const userNameMap = new Map<string, string>();
	for (const u of db
		.select({ id: user.id, name: user.name, slackId: user.slackId })
		.from(user)
		.all()) {
		userNameMap.set(u.id, u.name);
		if (u.slackId) userNameMap.set(u.slackId, u.name);
	}
	const resolveName = (id: string) => userNameMap.get(id) ?? id;

	const nowMs = now.getTime();
	const itemsMap = new Map<string, CoordinatorQueueItem>();
	const ensureItem = (programSlug: string, projectId: string): CoordinatorQueueItem => {
		const key = itemKey(programSlug, projectId);
		let item = itemsMap.get(key);
		if (!item) {
			item = {
				programSlug,
				projectId,
				title: null,
				author: null,
				evidenceSeconds: null,
				lease: null,
				claim: null,
				audit: null,
				recommendation: null,
				humanReview: null,
				isMyTriage: false
			};
			itemsMap.set(key, item);
		}
		return item;
	};

	// Active non-expired daemon leases.
	for (const row of db.select().from(daemonLeases).all()) {
		if (TERMINAL_LEASE_STATUSES.has(row.status)) continue;
		const expMs = Date.parse(row.expiresAt);
		if (Number.isFinite(expMs) && expMs <= nowMs) continue;
		const item = ensureItem(row.programSlug, row.projectId);
		item.lease = {
			daemonId: row.daemonId,
			reviewerId: row.reviewerId,
			reviewerName: resolveName(row.reviewerId),
			isMine: row.reviewerId === reviewerId,
			status: row.status,
			expiresAt: row.expiresAt
		};
	}

	// Reviewer claims.
	for (const row of db.select().from(reviewerClaims).all()) {
		const item = ensureItem(row.programSlug, row.projectId);
		item.claim = {
			reviewerId: row.reviewerId,
			reviewerName: resolveName(row.reviewerId),
			isMine: row.reviewerId === reviewerId,
			claimedAt: row.claimedAt
		};
	}

	// Latest audit per project.
	const auditRows = db.select().from(audits).all();
	auditRows.sort((a, b) => b.auditedAt.localeCompare(a.auditedAt));
	const seenAudits = new Set<string>();
	for (const row of auditRows) {
		const key = itemKey(row.programSlug, row.projectId);
		if (seenAudits.has(key)) continue;
		seenAudits.add(key);
		const item = ensureItem(row.programSlug, row.projectId);
		let passCount = 0;
		let warnCount = 0;
		let failCount = 0;
		let blockerFailCount = 0;
		let errorCount = 0;
		const failedBlockerIds: string[] = [];
		try {
			const bundle = JSON.parse(row.bundleJson) as {
				checks?: Array<{ checkId?: string; status?: string; severity?: string }>;
				project?: { title?: string; author?: string; evidenceSeconds?: number };
			};
			if (bundle.project?.title && !item.title) item.title = bundle.project.title;
			if (bundle.project?.author && !item.author) item.author = bundle.project.author;
			if (typeof bundle.project?.evidenceSeconds === 'number' && item.evidenceSeconds === null) {
				item.evidenceSeconds = bundle.project.evidenceSeconds;
			}
			for (const c of bundle.checks ?? []) {
				if (c.status === 'pass') passCount += 1;
				else if (c.status === 'warn') warnCount += 1;
				else if (c.status === 'fail') {
					failCount += 1;
					if (c.severity === 'blocker') {
						blockerFailCount += 1;
						if (c.checkId) failedBlockerIds.push(c.checkId);
					}
				} else if (c.status === 'error') {
					errorCount += 1;
				}
			}
		} catch {
			// ignore malformed JSON
		}
		item.audit = {
			auditedAt: row.auditedAt,
			auditedBy: row.auditedBy,
			passCount,
			warnCount,
			failCount,
			blockerFailCount,
			errorCount,
			failedBlockerIds
		};
	}

	// Map sessionId -> ownerReviewerId for recommendation ownership attribution.
	const sessionOwnerMap = new Map<string, string>();
	for (const s of db
		.select({ sessionId: acpSessions.sessionId, ownerReviewerId: acpSessions.ownerReviewerId })
		.from(acpSessions)
		.all()) {
		sessionOwnerMap.set(s.sessionId, s.ownerReviewerId);
	}

	// Latest recommendation per project.
	const recRows = db.select().from(recommendations).all();
	recRows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
	const seenRecs = new Set<string>();
	for (const row of recRows) {
		const key = itemKey(row.programSlug, row.projectId);
		if (seenRecs.has(key)) continue;
		seenRecs.add(key);
		const item = ensureItem(row.programSlug, row.projectId);
		try {
			const payload = JSON.parse(row.payloadJson) as {
				decision?: 'approved' | 'changes' | 'rejected';
				confidence?: number;
				summary?: string;
				demoExpectation?: string;
			};
			const ownerReviewerId = sessionOwnerMap.get(row.sessionId) ?? null;
			item.recommendation = {
				recommendationId: row.recommendationId,
				decision: payload.decision ?? 'changes',
				confidence: typeof payload.confidence === 'number' ? payload.confidence : null,
				summary: payload.summary ?? '',
				demoExpectation: payload.demoExpectation ?? 'unknown',
				createdAt: row.createdAt,
				ownerReviewerId,
				ownerName: ownerReviewerId ? resolveName(ownerReviewerId) : null,
				isMine: ownerReviewerId === reviewerId
			};
		} catch {
			// ignore malformed payload
		}
	}

	// Latest human review per project.
	const reviewRows = db.select().from(humanReviews).all();
	reviewRows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
	const seenReviews = new Set<string>();
	for (const row of reviewRows) {
		const key = itemKey(row.programSlug, row.projectId);
		if (seenReviews.has(key)) continue;
		seenReviews.add(key);
		const item = ensureItem(row.programSlug, row.projectId);
		try {
			const payload = JSON.parse(row.payloadJson) as {
				status?: string;
				finalDecision?: string;
			};
			item.humanReview = {
				status: payload.status ?? 'pending',
				finalDecision: payload.finalDecision ?? null,
				updatedAt: row.updatedAt
			};
		} catch {
			// ignore malformed payload
		}
	}

	const coordinatorItems: CoordinatorQueueItem[] = [];
	for (const item of itemsMap.values()) {
		const sentForLatest = isReviewSentForLatest(item.humanReview, item.recommendation);
		item.isMyTriage = Boolean(
			item.lease?.isMine || (item.recommendation?.isMine && !sentForLatest)
		);
		coordinatorItems.push(item);
	}

	return {
		daemonLinks,
		hasRegisteredDaemons: myDaemons.length > 0,
		fallbackEnrolledPrograms: [...fallbackEnrolledSet],
		programNames: programNameMap,
		coordinatorItems
	};
}
