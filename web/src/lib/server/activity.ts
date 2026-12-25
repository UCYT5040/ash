import { randomUUID } from 'node:crypto';
import {
	ActivityLogSchema,
	GlobalCheckReportCreateSchema,
	GlobalCheckReportSchema,
	ReviewDraftSnapshotSchema,
	ReviewEditLogSchema,
	type ActivityLog,
	type EditBaselineSource,
	type GlobalCheckReport,
	type GlobalCheckReportCreate,
	type GlobalCheckReportStatus,
	type ReviewDraftSnapshot,
	type ReviewEditLog
} from '@ash/shared';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { CoordinatorDb } from './db';
import { activityLogs, globalCheckReports, reviewEditLogs } from './db/schema';

export const EDIT_GROUP_WINDOW_MS = 15 * 60 * 1000;

export interface LogActivityInput {
	reviewerId: string;
	action: string;
	targetType: string;
	targetId: string;
	programSlug?: string | null;
	projectId?: string | null;
	details?: Record<string, unknown>;
}

export function logActivity(
	db: CoordinatorDb,
	input: LogActivityInput,
	now: Date = new Date()
): ActivityLog {
	const entry = ActivityLogSchema.parse({
		logId: randomUUID(),
		reviewerId: input.reviewerId,
		action: input.action,
		targetType: input.targetType,
		targetId: input.targetId,
		programSlug: input.programSlug ?? null,
		projectId: input.projectId ?? null,
		...(input.details ? { details: input.details } : {}),
		createdAt: now.toISOString()
	});

	db.insert(activityLogs)
		.values({
			logId: entry.logId,
			reviewerId: entry.reviewerId,
			action: entry.action,
			targetType: entry.targetType,
			targetId: entry.targetId,
			programSlug: entry.programSlug ?? null,
			projectId: entry.projectId ?? null,
			detailsJson: entry.details ? JSON.stringify(entry.details) : null,
			createdAt: entry.createdAt
		})
		.run();

	return entry;
}

const TRACKED_DRAFT_FIELDS = [
	'decision',
	'note',
	'audit',
	'technicalFeatures',
	'deflateSeconds',
	'deflationReason'
] as const;

export function computeDraftChangedFields(
	before: ReviewDraftSnapshot,
	after: ReviewDraftSnapshot
): string[] {
	const changed: string[] = [];
	for (const key of TRACKED_DRAFT_FIELDS) {
		if (before[key] !== after[key]) {
			changed.push(key);
		}
	}
	return changed;
}

function rowToEditLog(row: typeof reviewEditLogs.$inferSelect): ReviewEditLog {
	return ReviewEditLogSchema.parse({
		editId: row.editId,
		programSlug: row.programSlug,
		projectId: row.projectId,
		projectTitle: row.projectTitle,
		recommendationId: row.recommendationId,
		reviewerId: row.reviewerId,
		baselineSource: row.baselineSource,
		before: JSON.parse(row.beforeJson),
		after: JSON.parse(row.afterJson),
		changedFields: JSON.parse(row.changedFieldsJson),
		editCount: row.editCount,
		firstEditedAt: row.firstEditedAt,
		lastEditedAt: row.lastEditedAt,
		analyzedAt: row.analyzedAt
	});
}

export interface RecordGroupedReviewEditInput {
	programSlug: string;
	projectId: string;
	projectTitle?: string | null;
	recommendationId: string;
	reviewerId: string;
	baselineSource: EditBaselineSource;
	before: ReviewDraftSnapshot;
	after: ReviewDraftSnapshot;
}

export function recordGroupedReviewEdit(
	db: CoordinatorDb,
	input: RecordGroupedReviewEditInput,
	now: Date = new Date()
): ReviewEditLog | null {
	const before = ReviewDraftSnapshotSchema.parse(input.before);
	const after = ReviewDraftSnapshotSchema.parse(input.after);
	const deltaFields = computeDraftChangedFields(before, after);
	if (deltaFields.length === 0) {
		return null;
	}

	const nowIso = now.toISOString();
	const latestRow = db
		.select()
		.from(reviewEditLogs)
		.where(
			and(
				eq(reviewEditLogs.programSlug, input.programSlug),
				eq(reviewEditLogs.projectId, input.projectId),
				eq(reviewEditLogs.reviewerId, input.reviewerId),
				eq(reviewEditLogs.recommendationId, input.recommendationId)
			)
		)
		.orderBy(desc(reviewEditLogs.lastEditedAt))
		.get();

	if (
		latestRow &&
		!latestRow.analyzedAt &&
		now.getTime() - Date.parse(latestRow.lastEditedAt) <= EDIT_GROUP_WINDOW_MS
	) {
		const originalBefore = ReviewDraftSnapshotSchema.parse(JSON.parse(latestRow.beforeJson));
		const mergedChangedFields = computeDraftChangedFields(originalBefore, after);
		const nextCount = latestRow.editCount + 1;

		db.update(reviewEditLogs)
			.set({
				afterJson: JSON.stringify(after),
				changedFieldsJson: JSON.stringify(mergedChangedFields),
				editCount: nextCount,
				lastEditedAt: nowIso,
				...(input.projectTitle ? { projectTitle: input.projectTitle } : {})
			})
			.where(eq(reviewEditLogs.editId, latestRow.editId))
			.run();

		logActivity(
			db,
			{
				reviewerId: input.reviewerId,
				action: 'draft.edited',
				targetType: 'review_edit',
				targetId: latestRow.editId,
				programSlug: input.programSlug,
				projectId: input.projectId,
				details: {
					editId: latestRow.editId,
					grouped: true,
					editCount: nextCount,
					changedFields: mergedChangedFields
				}
			},
			now
		);

		const updated = db
			.select()
			.from(reviewEditLogs)
			.where(eq(reviewEditLogs.editId, latestRow.editId))
			.get()!;
		return rowToEditLog(updated);
	}

	const entry = ReviewEditLogSchema.parse({
		editId: randomUUID(),
		programSlug: input.programSlug,
		projectId: input.projectId,
		projectTitle: input.projectTitle ?? null,
		recommendationId: input.recommendationId,
		reviewerId: input.reviewerId,
		baselineSource: input.baselineSource,
		before,
		after,
		changedFields: deltaFields,
		editCount: 1,
		firstEditedAt: nowIso,
		lastEditedAt: nowIso,
		analyzedAt: null
	});

	db.insert(reviewEditLogs)
		.values({
			editId: entry.editId,
			programSlug: entry.programSlug,
			projectId: entry.projectId,
			projectTitle: entry.projectTitle ?? null,
			recommendationId: entry.recommendationId,
			reviewerId: entry.reviewerId,
			baselineSource: entry.baselineSource,
			beforeJson: JSON.stringify(entry.before),
			afterJson: JSON.stringify(entry.after),
			changedFieldsJson: JSON.stringify(entry.changedFields),
			editCount: entry.editCount,
			firstEditedAt: entry.firstEditedAt,
			lastEditedAt: entry.lastEditedAt,
			analyzedAt: null
		})
		.run();

	logActivity(
		db,
		{
			reviewerId: input.reviewerId,
			action: 'draft.edited',
			targetType: 'review_edit',
			targetId: entry.editId,
			programSlug: input.programSlug,
			projectId: input.projectId,
			details: {
				editId: entry.editId,
				grouped: false,
				editCount: 1,
				changedFields: deltaFields
			}
		},
		now
	);

	return entry;
}

export function listReviewerEditLogs(
	db: CoordinatorDb,
	reviewerId: string,
	opts: { limit?: number; onlyUnanalyzed?: boolean } = {}
): ReviewEditLog[] {
	const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);
	const condition = opts.onlyUnanalyzed
		? and(eq(reviewEditLogs.reviewerId, reviewerId), isNull(reviewEditLogs.analyzedAt))
		: eq(reviewEditLogs.reviewerId, reviewerId);

	return db
		.select()
		.from(reviewEditLogs)
		.where(condition)
		.orderBy(desc(reviewEditLogs.lastEditedAt))
		.limit(limit)
		.all()
		.map(rowToEditLog);
}

export function markEditLogsAnalyzed(
	db: CoordinatorDb,
	reviewerId: string,
	editIds: string[],
	opts: { changeSummary?: string } = {},
	now: Date = new Date()
): number {
	const uniqueIds = [...new Set(editIds.map((id) => id.trim()).filter(Boolean))];
	if (uniqueIds.length === 0) return 0;

	const nowIso = now.toISOString();
	const updated = db
		.update(reviewEditLogs)
		.set({ analyzedAt: nowIso })
		.where(
			and(eq(reviewEditLogs.reviewerId, reviewerId), inArray(reviewEditLogs.editId, uniqueIds))
		)
		.returning({ editId: reviewEditLogs.editId })
		.all();

	logActivity(
		db,
		{
			reviewerId,
			action: 'style.refined_from_edits',
			targetType: 'style_profile',
			targetId: reviewerId,
			details: {
				editIds: updated.map((u) => u.editId),
				count: updated.length,
				...(opts.changeSummary ? { changeSummary: opts.changeSummary } : {})
			}
		},
		now
	);

	return updated.length;
}

export interface ReviewerEditStats {
	totalGroupedEdits: number;
	unanalyzedEdits: number;
	totalIndividualSaves: number;
	fieldEditCounts: Record<string, number>;
}

export function getReviewerEditStats(db: CoordinatorDb, reviewerId: string): ReviewerEditStats {
	const rows = db
		.select({
			changedFieldsJson: reviewEditLogs.changedFieldsJson,
			editCount: reviewEditLogs.editCount,
			analyzedAt: reviewEditLogs.analyzedAt
		})
		.from(reviewEditLogs)
		.where(eq(reviewEditLogs.reviewerId, reviewerId))
		.all();

	let unanalyzedEdits = 0;
	let totalIndividualSaves = 0;
	const fieldEditCounts: Record<string, number> = {};

	for (const row of rows) {
		if (!row.analyzedAt) unanalyzedEdits += 1;
		totalIndividualSaves += row.editCount;
		try {
			const fields = JSON.parse(row.changedFieldsJson) as string[];
			for (const field of fields) {
				fieldEditCounts[field] = (fieldEditCounts[field] ?? 0) + 1;
			}
		} catch {
			// ignore malformed row
		}
	}

	return {
		totalGroupedEdits: rows.length,
		unanalyzedEdits,
		totalIndividualSaves,
		fieldEditCounts
	};
}

function rowToGlobalReport(row: typeof globalCheckReports.$inferSelect): GlobalCheckReport {
	return GlobalCheckReportSchema.parse({
		reportId: row.reportId,
		programSlug: row.programSlug,
		projectId: row.projectId,
		...(row.sessionId ? { sessionId: row.sessionId } : {}),
		reportedByReviewerId: row.reportedByReviewerId,
		title: row.title,
		category: row.category,
		trigger: row.trigger,
		...(row.suggestedCheckId ? { suggestedCheckId: row.suggestedCheckId } : {}),
		description: row.description,
		...(row.evidence ? { evidence: row.evidence } : {}),
		status: row.status,
		resolutionNote: row.resolutionNote,
		resolvedByReviewerId: row.resolvedByReviewerId,
		resolvedAt: row.resolvedAt,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt
	});
}

export function createGlobalCheckReport(
	db: CoordinatorDb,
	reviewerId: string,
	rawInput: GlobalCheckReportCreate,
	now: Date = new Date()
): GlobalCheckReport {
	const input = GlobalCheckReportCreateSchema.parse(rawInput);
	const nowIso = now.toISOString();
	const report = GlobalCheckReportSchema.parse({
		...input,
		reportId: randomUUID(),
		reportedByReviewerId: reviewerId,
		status: 'open',
		resolutionNote: null,
		resolvedByReviewerId: null,
		resolvedAt: null,
		createdAt: nowIso,
		updatedAt: nowIso
	});

	db.insert(globalCheckReports)
		.values({
			reportId: report.reportId,
			programSlug: report.programSlug,
			projectId: report.projectId,
			sessionId: report.sessionId ?? null,
			reportedByReviewerId: report.reportedByReviewerId,
			title: report.title,
			category: report.category,
			trigger: report.trigger,
			suggestedCheckId: report.suggestedCheckId ?? null,
			description: report.description,
			evidence: report.evidence ?? null,
			status: report.status,
			resolutionNote: null,
			resolvedByReviewerId: null,
			resolvedAt: null,
			createdAt: report.createdAt,
			updatedAt: report.updatedAt
		})
		.run();

	logActivity(
		db,
		{
			reviewerId,
			action: 'global_report.created',
			targetType: 'global_check_report',
			targetId: report.reportId,
			programSlug: report.programSlug,
			projectId: report.projectId,
			details: {
				title: report.title,
				category: report.category,
				trigger: report.trigger,
				suggestedCheckId: report.suggestedCheckId ?? null
			}
		},
		now
	);

	return report;
}

export function listGlobalCheckReports(
	db: CoordinatorDb,
	opts: { status?: GlobalCheckReportStatus | 'all'; limit?: number } = {}
): GlobalCheckReport[] {
	const limit = Math.min(Math.max(opts.limit ?? 100, 1), 200);
	const rows =
		opts.status && opts.status !== 'all'
			? db
					.select()
					.from(globalCheckReports)
					.where(eq(globalCheckReports.status, opts.status))
					.orderBy(desc(globalCheckReports.createdAt))
					.limit(limit)
					.all()
			: db
					.select()
					.from(globalCheckReports)
					.orderBy(desc(globalCheckReports.createdAt))
					.limit(limit)
					.all();

	return rows.map(rowToGlobalReport);
}

export function updateGlobalCheckReportStatus(
	db: CoordinatorDb,
	input: {
		reportId: string;
		actorReviewerId: string;
		status: GlobalCheckReportStatus;
		resolutionNote?: string;
	},
	now: Date = new Date()
): GlobalCheckReport | null {
	const existing = db
		.select()
		.from(globalCheckReports)
		.where(eq(globalCheckReports.reportId, input.reportId))
		.get();
	if (!existing) return null;

	const nowIso = now.toISOString();
	const isClosing = input.status === 'resolved' || input.status === 'dismissed';
	const note = input.resolutionNote?.trim() || null;

	db.update(globalCheckReports)
		.set({
			status: input.status,
			resolutionNote: isClosing ? note : null,
			resolvedByReviewerId: isClosing ? input.actorReviewerId : null,
			resolvedAt: isClosing ? nowIso : null,
			updatedAt: nowIso
		})
		.where(eq(globalCheckReports.reportId, input.reportId))
		.run();

	const action =
		input.status === 'resolved'
			? 'global_report.resolved'
			: input.status === 'dismissed'
				? 'global_report.dismissed'
				: 'global_report.reopened';

	logActivity(
		db,
		{
			reviewerId: input.actorReviewerId,
			action,
			targetType: 'global_check_report',
			targetId: existing.reportId,
			programSlug: existing.programSlug,
			projectId: existing.projectId,
			details: {
				previousStatus: existing.status,
				newStatus: input.status,
				...(note ? { resolutionNote: note } : {})
			}
		},
		now
	);

	const updated = db
		.select()
		.from(globalCheckReports)
		.where(eq(globalCheckReports.reportId, input.reportId))
		.get()!;
	return rowToGlobalReport(updated);
}
