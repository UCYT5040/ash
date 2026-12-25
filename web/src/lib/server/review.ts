import { randomUUID } from 'node:crypto';
import {
	ReviewerCommentSchema,
	type EditBaselineSource,
	type HumanReview,
	type RecommendationDecision,
	type ReviewDraftSnapshot,
	type ReviewerComment
} from '@ash/shared';
import { and, asc, eq } from 'drizzle-orm';
import {
	createEmptyFeedbackState,
	ReviewFeedbackStateSchema,
	type ReviewFeedbackState
} from '../feedback';
import { logActivity, recordGroupedReviewEdit } from './activity';
import { CoordinatorService } from './coordinator';
import type { CoordinatorDb } from './db';
import { daemons, programNames, reviewerComments, reviewFeedback, user } from './db/schema';
import { listUserDaemonLinks, type UserDaemonLink } from './onboarding';

export interface ReviewLayoutData {
	programSlug: string;
	programName: string;
	projectId: string;
	reviewerId: string;
	daemonLinks: UserDaemonLink[];
	hasRegisteredDaemons: boolean;
	snapshot: ReturnType<CoordinatorService['getProjectSnapshot']>;
	feedback: ReviewFeedbackState;
	comments: ReviewerComment[];
	reviewerNames: Record<string, string>;
	claimOwnerName: string | null;
	leaseOwnerName: string | null;
}

export function loadReviewFeedback(
	db: CoordinatorDb,
	input: { programSlug: string; projectId: string; reviewerId: string }
): ReviewFeedbackState {
	const row = db
		.select()
		.from(reviewFeedback)
		.where(
			and(
				eq(reviewFeedback.programSlug, input.programSlug),
				eq(reviewFeedback.projectId, input.projectId),
				eq(reviewFeedback.reviewerId, input.reviewerId)
			)
		)
		.get();
	if (!row) return createEmptyFeedbackState();
	try {
		const parsed = ReviewFeedbackStateSchema.safeParse(JSON.parse(row.payloadJson));
		if (parsed.success) return parsed.data;
	} catch {
		// fall back to empty state
	}
	return createEmptyFeedbackState();
}

export function saveReviewFeedback(
	db: CoordinatorDb,
	input: {
		programSlug: string;
		projectId: string;
		reviewerId: string;
		feedback: ReviewFeedbackState;
	},
	now: Date = new Date()
): ReviewFeedbackState {
	const updatedAt = now.toISOString();
	const validated = ReviewFeedbackStateSchema.parse({
		...input.feedback,
		updatedAt
	});

	db.insert(reviewFeedback)
		.values({
			programSlug: input.programSlug,
			projectId: input.projectId,
			reviewerId: input.reviewerId,
			payloadJson: JSON.stringify(validated),
			updatedAt
		})
		.onConflictDoUpdate({
			target: [
				reviewFeedback.programSlug,
				reviewFeedback.projectId,
				reviewFeedback.reviewerId
			],
			set: {
				payloadJson: JSON.stringify(validated),
				updatedAt
			}
		})
		.run();

	logActivity(
		db,
		{
			reviewerId: input.reviewerId,
			action: 'feedback.saved',
			targetType: 'review_feedback',
			targetId: `${input.programSlug}/${input.projectId}`,
			programSlug: input.programSlug,
			projectId: input.projectId,
			details: {
				staticCount: Object.keys(validated.staticChecks).length,
				acpCount: Object.keys(validated.acpChecks).length,
				hasDemoFeedback: Boolean(validated.demo.comment?.trim() || validated.demo.outcome),
				hasOverallComment: Boolean(validated.overallComment.trim())
			}
		},
		now
	);

	return validated;
}

export function clearReviewFeedback(
	db: CoordinatorDb,
	input: { programSlug: string; projectId: string; reviewerId: string },
	now: Date = new Date()
): void {
	db.delete(reviewFeedback)
		.where(
			and(
				eq(reviewFeedback.programSlug, input.programSlug),
				eq(reviewFeedback.projectId, input.projectId),
				eq(reviewFeedback.reviewerId, input.reviewerId)
			)
		)
		.run();

	logActivity(
		db,
		{
			reviewerId: input.reviewerId,
			action: 'feedback.cleared',
			targetType: 'review_feedback',
			targetId: `${input.programSlug}/${input.projectId}`,
			programSlug: input.programSlug,
			projectId: input.projectId
		},
		now
	);
}

export function loadReviewLayoutData(
	db: CoordinatorDb,
	input: {
		userId: string;
		reviewerId: string;
		programSlug: string;
		projectId: string;
		autoClaim?: boolean;
	},
	now: Date = new Date()
): ReviewLayoutData {
	const coordinator = new CoordinatorService(db);

	if (input.autoClaim !== false) {
		coordinator.claimProject(
			{
				reviewerId: input.reviewerId,
				programSlug: input.programSlug,
				projectId: input.projectId
			},
			now
		);
	}

	const snapshot = coordinator.getProjectSnapshot(input.programSlug, input.projectId);
	const programRow = db
		.select({ name: programNames.name })
		.from(programNames)
		.where(eq(programNames.programId, input.programSlug))
		.get();

	const userRows = db
		.select({ id: user.id, name: user.name, slackId: user.slackId })
		.from(user)
		.all();
	const userNameMap = new Map<string, string>();
	const reviewerNames: Record<string, string> = {};
	for (const u of userRows) {
		userNameMap.set(u.id, u.name);
		reviewerNames[u.id] = u.name;
		if (u.slackId) {
			userNameMap.set(u.slackId, u.name);
			reviewerNames[u.slackId] = u.name;
		}
	}

	const feedback = loadReviewFeedback(db, {
		programSlug: input.programSlug,
		projectId: input.projectId,
		reviewerId: input.reviewerId
	});
	const comments = listReviewerComments(db, input.programSlug, input.projectId);

	const claimOwnerId = snapshot.assignment.reviewerClaim?.reviewerId ?? null;
	const leaseOwnerId = snapshot.assignment.daemonLease?.reviewerId ?? null;
	const daemonLinks = listUserDaemonLinks(db, input.userId);
	const myDaemons = db
		.select({ daemonId: daemons.daemonId })
		.from(daemons)
		.where(eq(daemons.reviewerId, input.reviewerId))
		.all();

	return {
		programSlug: input.programSlug,
		programName: programRow?.name ?? input.programSlug,
		projectId: input.projectId,
		reviewerId: input.reviewerId,
		daemonLinks,
		hasRegisteredDaemons: myDaemons.length > 0,
		snapshot,
		feedback,
		comments,
		reviewerNames,
		claimOwnerName: claimOwnerId ? (userNameMap.get(claimOwnerId) ?? claimOwnerId) : null,
		leaseOwnerName: leaseOwnerId ? (userNameMap.get(leaseOwnerId) ?? leaseOwnerId) : null
	};
}

export interface SaveHumanReviewDraftInput {
	programSlug: string;
	projectId: string;
	projectTitle?: string | null;
	reviewerId: string;
	decision: RecommendationDecision;
	note: string;
	audit?: string;
	technicalFeatures?: string;
	deflateSeconds?: number | null;
	deflationReason?: string;
	checks?: boolean[];
	customFields?: Record<string, string | boolean | string[]>;
	recommendationId?: string;
}

export function saveHumanReviewDraft(
	db: CoordinatorDb,
	input: SaveHumanReviewDraftInput,
	now: Date = new Date()
): HumanReview {
	const coordinator = new CoordinatorService(db);
	const snapshot = coordinator.getProjectSnapshot(input.programSlug, input.projectId);
	const latestRec = snapshot.latestRecommendation;
	const priorHuman = snapshot.latestHumanReview;
	const recommendationId =
		input.recommendationId?.trim() ||
		latestRec?.recommendationId ||
		`manual-${input.projectId}`;

	const baselineSource: EditBaselineSource = priorHuman
		? 'human'
		: latestRec?.source === 'deterministic'
			? 'deterministic'
			: 'acp';

	const beforeSnapshot: ReviewDraftSnapshot = priorHuman
		? {
				decision: priorHuman.finalDecision ?? latestRec?.decision ?? 'approved',
				note: priorHuman.editedDraft?.note ?? '',
				audit: priorHuman.editedDraft?.audit ?? '',
				technicalFeatures: priorHuman.editedDraft?.technicalFeatures ?? '',
				deflateSeconds: priorHuman.editedDraft?.deflateSeconds ?? null,
				deflationReason: priorHuman.editedDraft?.deflationReason ?? ''
			}
		: latestRec
			? {
					decision: latestRec.decision,
					note: latestRec.draftNote,
					audit: latestRec.internalNote ?? '',
					technicalFeatures: latestRec.technicalFeatures ?? '',
					deflateSeconds: latestRec.deflateSeconds ?? null,
					deflationReason: latestRec.deflationReason ?? ''
				}
			: {
					decision: input.decision,
					note: '',
					audit: '',
					technicalFeatures: '',
					deflateSeconds: null,
					deflationReason: ''
				};

	const afterSnapshot: ReviewDraftSnapshot = {
		decision: input.decision,
		note: input.note,
		audit: input.audit ?? '',
		technicalFeatures: input.technicalFeatures ?? '',
		deflateSeconds: input.deflateSeconds ?? null,
		deflationReason: input.deflationReason ?? ''
	};

	let status: HumanReview['status'] = 'edited';
	if (latestRec) {
		if (latestRec.decision !== input.decision) {
			status = 'overridden';
		} else if (
			input.note === latestRec.draftNote &&
			(input.audit ?? '') === (latestRec.internalNote ?? '') &&
			(input.technicalFeatures ?? '') === (latestRec.technicalFeatures ?? '') &&
			(input.deflateSeconds ?? null) === (latestRec.deflateSeconds ?? null) &&
			(input.deflationReason ?? '') === (latestRec.deflationReason ?? '')
		) {
			status = 'accepted';
		}
	}

	const review: HumanReview = {
		recommendationId,
		projectId: input.projectId,
		programSlug: input.programSlug,
		reviewerId: input.reviewerId,
		status,
		updatedAt: now.toISOString(),
		finalDecision: input.decision,
		editedDraft: {
			note: input.note,
			...(input.audit !== undefined ? { audit: input.audit } : {}),
			...(input.technicalFeatures !== undefined
				? { technicalFeatures: input.technicalFeatures }
				: {}),
			...(input.deflateSeconds !== undefined ? { deflateSeconds: input.deflateSeconds } : {}),
			...(input.deflationReason !== undefined ? { deflationReason: input.deflationReason } : {}),
			...(input.checks !== undefined ? { checks: input.checks } : {}),
			...(input.customFields !== undefined ? { customFields: input.customFields } : {})
		}
	};

	const saved = coordinator.upsertHumanReview(review);

	logActivity(
		db,
		{
			reviewerId: input.reviewerId,
			action: 'draft.saved',
			targetType: 'human_review',
			targetId: recommendationId,
			programSlug: input.programSlug,
			projectId: input.projectId,
			details: {
				status,
				decision: input.decision,
				recommendationId,
				deflateSeconds: input.deflateSeconds ?? null,
				hasNote: Boolean(input.note.trim()),
				hasAudit: Boolean(input.audit?.trim()),
				hasTechnicalFeatures: Boolean(input.technicalFeatures?.trim())
			}
		},
		now
	);

	recordGroupedReviewEdit(
		db,
		{
			programSlug: input.programSlug,
			projectId: input.projectId,
			projectTitle: input.projectTitle ?? null,
			recommendationId,
			reviewerId: input.reviewerId,
			baselineSource,
			before: beforeSnapshot,
			after: afterSnapshot
		},
		now
	);

	return saved;
}

export function recordDraftSentToAri(
	db: CoordinatorDb,
	input: {
		programSlug: string;
		projectId: string;
		reviewerId: string;
		decision: RecommendationDecision;
		recommendationId?: string;
		deflateSeconds?: number | null;
		ariUrl?: string;
		projectTitle?: string | null;
	},
	now: Date = new Date()
) {
	return logActivity(
		db,
		{
			reviewerId: input.reviewerId,
			action: 'draft.sent_to_ari',
			targetType: 'human_review',
			targetId: input.recommendationId ?? `${input.programSlug}/${input.projectId}`,
			programSlug: input.programSlug,
			projectId: input.projectId,
			details: {
				decision: input.decision,
				recommendationId: input.recommendationId ?? null,
				deflateSeconds: input.deflateSeconds ?? null,
				ariUrl: input.ariUrl ?? null,
				projectTitle: input.projectTitle ?? null
			}
		},
		now
	);
}

export function markHumanReviewSubmitted(
	db: CoordinatorDb,
	input: {
		programSlug: string;
		projectId: string;
		reviewerId: string;
		decision?: RecommendationDecision;
		source: 'manual' | 'auto_reconcile';
		projectTitle?: string | null;
		decidedAt?: string | null;
		recommendationId?: string;
	},
	now: Date = new Date()
): { review: HumanReview; alreadySubmitted: boolean } {
	const coordinator = new CoordinatorService(db);
	const snapshot = coordinator.getProjectSnapshot(input.programSlug, input.projectId);

	try {
		coordinator.releaseClaim(
			input.programSlug,
			input.projectId,
			input.reviewerId,
			input.source === 'auto_reconcile'
		);
	} catch {
		// Ignore 409 if manual mark-submitted runs on a claim held by someone else.
	}

	const priorHuman = snapshot.latestHumanReview;
	const latestRec = snapshot.latestRecommendation;
	if (
		priorHuman &&
		priorHuman.status === 'sent' &&
		(!latestRec || priorHuman.updatedAt >= latestRec.createdAt)
	) {
		return { review: priorHuman, alreadySubmitted: true };
	}

	const recommendationId =
		input.recommendationId?.trim() ||
		latestRec?.recommendationId ||
		priorHuman?.recommendationId ||
		`manual-${input.projectId}`;
	const finalDecision: RecommendationDecision =
		input.decision ?? priorHuman?.finalDecision ?? latestRec?.decision ?? 'approved';

	const review: HumanReview = {
		recommendationId,
		projectId: input.projectId,
		programSlug: input.programSlug,
		reviewerId: input.reviewerId,
		status: 'sent',
		updatedAt: now.toISOString(),
		finalDecision,
		...(priorHuman?.editedDraft ? { editedDraft: priorHuman.editedDraft } : {})
	};

	const saved = coordinator.upsertHumanReview(review);

	logActivity(
		db,
		{
			reviewerId: input.reviewerId,
			action: 'review.marked_submitted',
			targetType: 'human_review',
			targetId: recommendationId,
			programSlug: input.programSlug,
			projectId: input.projectId,
			details: {
				source: input.source,
				decision: finalDecision,
				recommendationId,
				projectTitle: input.projectTitle ?? null,
				decidedAt: input.decidedAt ?? null
			}
		},
		now
	);

	return { review: saved, alreadySubmitted: false };
}

export function reopenHumanReview(
	db: CoordinatorDb,
	input: {
		programSlug: string;
		projectId: string;
		reviewerId: string;
	},
	now: Date = new Date()
): HumanReview | null {
	const coordinator = new CoordinatorService(db);
	const snapshot = coordinator.getProjectSnapshot(input.programSlug, input.projectId);
	const priorHuman = snapshot.latestHumanReview;
	if (!priorHuman || priorHuman.status !== 'sent') {
		return priorHuman ?? null;
	}

	const review: HumanReview = {
		...priorHuman,
		status: 'edited',
		updatedAt: now.toISOString()
	};
	const saved = coordinator.upsertHumanReview(review);

	logActivity(
		db,
		{
			reviewerId: input.reviewerId,
			action: 'review.reopened',
			targetType: 'human_review',
			targetId: review.recommendationId,
			programSlug: input.programSlug,
			projectId: input.projectId
		},
		now
	);

	return saved;
}

export function listReviewerComments(
	db: CoordinatorDb,
	programSlug: string,
	projectId: string
): ReviewerComment[] {
	const rows = db
		.select()
		.from(reviewerComments)
		.where(
			and(
				eq(reviewerComments.programSlug, programSlug),
				eq(reviewerComments.projectId, projectId)
			)
		)
		.orderBy(asc(reviewerComments.createdAt))
		.all();

	const users = db
		.select({ id: user.id, name: user.name, slackId: user.slackId })
		.from(user)
		.all();
	const nameMap = new Map<string, string>();
	for (const u of users) {
		nameMap.set(u.id, u.name);
		if (u.slackId) nameMap.set(u.slackId, u.name);
	}

	return rows.map((row) =>
		ReviewerCommentSchema.parse({
			commentId: row.commentId,
			programSlug: row.programSlug,
			projectId: row.projectId,
			authorReviewerId: row.authorReviewerId,
			authorName: nameMap.get(row.authorReviewerId) ?? null,
			body: row.body,
			createdAt: row.createdAt,
			updatedAt: row.updatedAt
		})
	);
}

export function addReviewerComment(
	db: CoordinatorDb,
	input: {
		programSlug: string;
		projectId: string;
		authorReviewerId: string;
		body: string;
	},
	now: Date = new Date()
): ReviewerComment {
	const body = input.body.trim();
	if (!body) {
		throw new Error('Comment cannot be empty.');
	}
	if (body.length > 4000) {
		throw new Error('Comment must be 4000 characters or fewer.');
	}

	const nowIso = now.toISOString();
	const authorRow = db
		.select({ name: user.name })
		.from(user)
		.where(eq(user.slackId, input.authorReviewerId))
		.get();
	const comment = ReviewerCommentSchema.parse({
		commentId: randomUUID(),
		programSlug: input.programSlug,
		projectId: input.projectId,
		authorReviewerId: input.authorReviewerId,
		authorName: authorRow?.name ?? null,
		body,
		createdAt: nowIso,
		updatedAt: nowIso
	});

	db.insert(reviewerComments)
		.values({
			commentId: comment.commentId,
			programSlug: comment.programSlug,
			projectId: comment.projectId,
			authorReviewerId: comment.authorReviewerId,
			body: comment.body,
			createdAt: comment.createdAt,
			updatedAt: comment.updatedAt
		})
		.run();

	logActivity(
		db,
		{
			reviewerId: input.authorReviewerId,
			action: 'comment.created',
			targetType: 'reviewer_comment',
			targetId: comment.commentId,
			programSlug: comment.programSlug,
			projectId: comment.projectId,
			details: { length: comment.body.length }
		},
		now
	);

	return comment;
}

export function editReviewerComment(
	db: CoordinatorDb,
	input: {
		commentId: string;
		actorReviewerId: string;
		body: string;
	},
	now: Date = new Date()
): ReviewerComment | null {
	const existing = db
		.select()
		.from(reviewerComments)
		.where(eq(reviewerComments.commentId, input.commentId))
		.get();
	if (!existing || existing.authorReviewerId !== input.actorReviewerId) {
		return null;
	}

	const body = input.body.trim();
	if (!body) {
		throw new Error('Comment cannot be empty.');
	}
	if (body.length > 4000) {
		throw new Error('Comment must be 4000 characters or fewer.');
	}

	const updatedAt = now.toISOString();
	db.update(reviewerComments)
		.set({ body, updatedAt })
		.where(eq(reviewerComments.commentId, input.commentId))
		.run();

	logActivity(
		db,
		{
			reviewerId: input.actorReviewerId,
			action: 'comment.edited',
			targetType: 'reviewer_comment',
			targetId: existing.commentId,
			programSlug: existing.programSlug,
			projectId: existing.projectId,
			details: { length: body.length }
		},
		now
	);

	const authorRow = db
		.select({ name: user.name })
		.from(user)
		.where(eq(user.slackId, existing.authorReviewerId))
		.get();

	return ReviewerCommentSchema.parse({
		commentId: existing.commentId,
		programSlug: existing.programSlug,
		projectId: existing.projectId,
		authorReviewerId: existing.authorReviewerId,
		authorName: authorRow?.name ?? null,
		body,
		createdAt: existing.createdAt,
		updatedAt
	});
}

export function deleteReviewerComment(
	db: CoordinatorDb,
	input: {
		commentId: string;
		actorReviewerId: string;
	},
	now: Date = new Date()
): boolean {
	const existing = db
		.select()
		.from(reviewerComments)
		.where(eq(reviewerComments.commentId, input.commentId))
		.get();
	if (!existing || existing.authorReviewerId !== input.actorReviewerId) {
		return false;
	}

	db.delete(reviewerComments).where(eq(reviewerComments.commentId, input.commentId)).run();

	logActivity(
		db,
		{
			reviewerId: input.actorReviewerId,
			action: 'comment.deleted',
			targetType: 'reviewer_comment',
			targetId: existing.commentId,
			programSlug: existing.programSlug,
			projectId: existing.projectId
		},
		now
	);

	return true;
}
