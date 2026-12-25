import type { HumanReview, Recommendation } from '@ash/shared';
import { desc, eq } from 'drizzle-orm';
import { getReviewerEditStats, type ReviewerEditStats } from './activity';
import type { CoordinatorDb } from './db';
import {
	activityLogs,
	globalCheckReports,
	humanReviews,
	programNames,
	recommendations,
	reviewerClaims,
	user
} from './db/schema';
import {
	listDaemonsForDirectory,
	listUserDaemonLinks,
	type UserDaemonLink
} from './onboarding';

export interface ActivityFeedItem {
	logId: string;
	reviewerId: string;
	reviewerName: string;
	action: string;
	targetType: string;
	targetId: string;
	programSlug: string | null;
	projectId: string | null;
	details: Record<string, unknown> | null;
	createdAt: string;
}

export interface DashboardHomeStats {
	triaged: {
		totalProjects: number;
		approved: number;
		changes: number;
		rejected: number;
		deterministic: number;
		acp: number;
	};
	myReviews: {
		total: number;
		accepted: number;
		edited: number;
		overridden: number;
		sentToAriByMe: number;
		sentToAriTotal: number;
	};
	daemons: {
		online: number;
		total: number;
		mineOnline: number;
		mineTotal: number;
		activeClaimsMine: number;
		activeClaimsTotal: number;
	};
	learning: {
		editStats: ReviewerEditStats;
		openGlobalReports: number;
	};
	recentActivity: ActivityFeedItem[];
	daemonLinks: UserDaemonLink[];
	programNames: Record<string, string>;
}

export function loadDashboardHomeStats(
	db: CoordinatorDb,
	input: { userId: string; reviewerId: string },
	now: Date = new Date()
): DashboardHomeStats {
	const recRows = db
		.select({
			programSlug: recommendations.programSlug,
			projectId: recommendations.projectId,
			createdAt: recommendations.createdAt,
			payloadJson: recommendations.payloadJson
		})
		.from(recommendations)
		.orderBy(desc(recommendations.createdAt))
		.all();

	const latestByProject = new Map<string, Recommendation>();
	for (const row of recRows) {
		const key = `${row.programSlug}\0${row.projectId}`;
		if (latestByProject.has(key)) continue;
		try {
			latestByProject.set(key, JSON.parse(row.payloadJson) as Recommendation);
		} catch {
			// skip malformed row
		}
	}

	let approved = 0;
	let changes = 0;
	let rejected = 0;
	let deterministic = 0;
	let acp = 0;
	for (const rec of latestByProject.values()) {
		if (rec.decision === 'approved') approved += 1;
		else if (rec.decision === 'changes') changes += 1;
		else if (rec.decision === 'rejected') rejected += 1;
		if (rec.source === 'deterministic') deterministic += 1;
		else acp += 1;
	}

	const reviewRows = db
		.select({ payloadJson: humanReviews.payloadJson })
		.from(humanReviews)
		.all();
	let myReviewTotal = 0;
	let accepted = 0;
	let edited = 0;
	let overridden = 0;
	for (const row of reviewRows) {
		try {
			const review = JSON.parse(row.payloadJson) as HumanReview;
			if (review.reviewerId !== input.reviewerId) continue;
			myReviewTotal += 1;
			if (review.status === 'accepted') accepted += 1;
			else if (review.status === 'edited') edited += 1;
			else if (review.status === 'overridden') overridden += 1;
		} catch {
			// skip malformed row
		}
	}

	const sentRows = db
		.select({ reviewerId: activityLogs.reviewerId })
		.from(activityLogs)
		.where(eq(activityLogs.action, 'draft.sent_to_ari'))
		.all();
	const sentToAriTotal = sentRows.length;
	const sentToAriByMe = sentRows.filter((r) => r.reviewerId === input.reviewerId).length;

	const claimRows = db
		.select({ reviewerId: reviewerClaims.reviewerId })
		.from(reviewerClaims)
		.all();
	const activeClaimsTotal = claimRows.length;
	const activeClaimsMine = claimRows.filter((c) => c.reviewerId === input.reviewerId).length;

	const allDaemons = listDaemonsForDirectory(db, input.reviewerId, now);
	const myDaemons = allDaemons.filter((d) => d.isMine);

	const openGlobalReports = db
		.select({ reportId: globalCheckReports.reportId })
		.from(globalCheckReports)
		.where(eq(globalCheckReports.status, 'open'))
		.all().length;

	const editStats = getReviewerEditStats(db, input.reviewerId);

	const userRows = db
		.select({ id: user.id, name: user.name, slackId: user.slackId })
		.from(user)
		.all();
	const nameMap = new Map<string, string>();
	for (const u of userRows) {
		nameMap.set(u.id, u.name);
		if (u.slackId) nameMap.set(u.slackId, u.name);
	}

	const recentActivity: ActivityFeedItem[] = db
		.select()
		.from(activityLogs)
		.orderBy(desc(activityLogs.createdAt))
		.limit(20)
		.all()
		.map((row) => {
			let details: Record<string, unknown> | null = null;
			if (row.detailsJson) {
				try {
					details = JSON.parse(row.detailsJson) as Record<string, unknown>;
				} catch {
					details = null;
				}
			}
			return {
				logId: row.logId,
				reviewerId: row.reviewerId,
				reviewerName: nameMap.get(row.reviewerId) ?? row.reviewerId,
				action: row.action,
				targetType: row.targetType,
				targetId: row.targetId,
				programSlug: row.programSlug,
				projectId: row.projectId,
				details,
				createdAt: row.createdAt
			};
		});

	const progMap: Record<string, string> = {};
	for (const row of db.select().from(programNames).all()) {
		progMap[row.programId] = row.name;
	}

	return {
		triaged: {
			totalProjects: latestByProject.size,
			approved,
			changes,
			rejected,
			deterministic,
			acp
		},
		myReviews: {
			total: myReviewTotal,
			accepted,
			edited,
			overridden,
			sentToAriByMe,
			sentToAriTotal
		},
		daemons: {
			online: allDaemons.filter((d) => d.online).length,
			total: allDaemons.length,
			mineOnline: myDaemons.filter((d) => d.online).length,
			mineTotal: myDaemons.length,
			activeClaimsMine,
			activeClaimsTotal
		},
		learning: {
			editStats,
			openGlobalReports
		},
		recentActivity,
		daemonLinks: listUserDaemonLinks(db, input.userId),
		programNames: progMap
	};
}
