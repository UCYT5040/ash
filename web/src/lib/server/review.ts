import type { EditBaselineSource, HumanReview, RecommendationDecision, ReviewDraftSnapshot } from '@ash/shared';
import { and, eq } from 'drizzle-orm';
import {
	createEmptyFeedbackState,
	ReviewFeedbackStateSchema,
	type ReviewFeedbackState
} from '../feedback';
import { logActivity, recordGroupedReviewEdit } from './activity';
import { CoordinatorService } from './coordinator';
import type { CoordinatorDb } from './db';
import { daemons, programNames, reviewFeedback, user } from './db/schema';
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
		reviewerNames,
		claimOwnerName: claimOwnerId ? (userNameMap.get(claimOwnerId) ?? claimOwnerId) : null,
		leaseOwnerName: leaseOwnerId ? (userNameMap.get(leaseOwnerId) ?? leaseOwnerId) : null
	};
}

export interface SaveHumanReviewDraftInput {
	programSlug: string;
	projectId: string;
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

	recordGroupedReviewEdit(
		db,
		{
			programSlug: input.programSlug,
			projectId: input.projectId,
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
