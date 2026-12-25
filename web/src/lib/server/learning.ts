import {
	DEFAULT_REVIEW_GUIDE_MARKDOWN,
	ProgramReviewGuideSchema,
	ReviewerStyleProfileSchema,
	type LearningContext,
	type ProgramReviewGuide,
	type ReviewerStyleProfile
} from '@ash/shared';
import { asc, eq } from 'drizzle-orm';
import type { CoordinatorDb } from './db';
import { programReviewGuides, reviewerStyleProfiles } from './db/schema';

export function loadReviewerStyleProfile(
	db: CoordinatorDb,
	reviewerId: string
): ReviewerStyleProfile | null {
	const row = db
		.select({ payloadJson: reviewerStyleProfiles.payloadJson })
		.from(reviewerStyleProfiles)
		.where(eq(reviewerStyleProfiles.reviewerId, reviewerId))
		.get();
	if (!row) return null;

	try {
		const parsed = ReviewerStyleProfileSchema.safeParse(JSON.parse(row.payloadJson));
		return parsed.success ? parsed.data : null;
	} catch {
		return null;
	}
}

export function saveReviewerStyleProfile(
	db: CoordinatorDb,
	reviewerId: string,
	profile: ReviewerStyleProfile,
	now: Date = new Date()
): ReviewerStyleProfile {
	const validated = ReviewerStyleProfileSchema.parse({
		...profile,
		updatedAt: now.toISOString()
	});

	db.insert(reviewerStyleProfiles)
		.values({
			reviewerId,
			payloadJson: JSON.stringify(validated),
			updatedAt: validated.updatedAt
		})
		.onConflictDoUpdate({
			target: reviewerStyleProfiles.reviewerId,
			set: {
				payloadJson: JSON.stringify(validated),
				updatedAt: validated.updatedAt
			}
		})
		.run();

	return validated;
}

export function clearReviewerStyleProfile(db: CoordinatorDb, reviewerId: string): void {
	db.delete(reviewerStyleProfiles).where(eq(reviewerStyleProfiles.reviewerId, reviewerId)).run();
}

export function loadProgramReviewGuide(
	db: CoordinatorDb,
	programSlug: string
): ProgramReviewGuide {
	const specific = db
		.select()
		.from(programReviewGuides)
		.where(eq(programReviewGuides.programSlug, programSlug))
		.get();
	if (specific) {
		return ProgramReviewGuideSchema.parse({
			programSlug: specific.programSlug,
			content: specific.content,
			updatedAt: specific.updatedAt,
			updatedBy: specific.updatedBy
		});
	}

	if (programSlug !== '*') {
		const fallback = db
			.select()
			.from(programReviewGuides)
			.where(eq(programReviewGuides.programSlug, '*'))
			.get();
		if (fallback) {
			return ProgramReviewGuideSchema.parse({
				programSlug: fallback.programSlug,
				content: fallback.content,
				updatedAt: fallback.updatedAt,
				updatedBy: fallback.updatedBy
			});
		}
	}

	return {
		programSlug,
		content: DEFAULT_REVIEW_GUIDE_MARKDOWN,
		updatedAt: new Date(0).toISOString(),
		updatedBy: null
	};
}

export function listProgramReviewGuides(db: CoordinatorDb): ProgramReviewGuide[] {
	return db
		.select()
		.from(programReviewGuides)
		.orderBy(asc(programReviewGuides.programSlug))
		.all()
		.map((row) =>
			ProgramReviewGuideSchema.parse({
				programSlug: row.programSlug,
				content: row.content,
				updatedAt: row.updatedAt,
				updatedBy: row.updatedBy
			})
		);
}

export function saveProgramReviewGuide(
	db: CoordinatorDb,
	programSlug: string,
	content: string,
	updatedBy: string,
	now: Date = new Date()
): ProgramReviewGuide {
	const updatedAt = now.toISOString();
	const record = ProgramReviewGuideSchema.parse({
		programSlug: programSlug.trim() || '*',
		content,
		updatedAt,
		updatedBy
	});

	db.insert(programReviewGuides)
		.values({
			programSlug: record.programSlug,
			content: record.content,
			updatedAt: record.updatedAt,
			updatedBy: record.updatedBy ?? null
		})
		.onConflictDoUpdate({
			target: programReviewGuides.programSlug,
			set: {
				content: record.content,
				updatedAt: record.updatedAt,
				updatedBy: record.updatedBy ?? null
			}
		})
		.run();

	return record;
}

export function resetProgramReviewGuide(db: CoordinatorDb, programSlug: string): void {
	db.delete(programReviewGuides).where(eq(programReviewGuides.programSlug, programSlug)).run();
}

export function loadLearningContext(
	db: CoordinatorDb,
	reviewerId: string,
	programSlug: string
): LearningContext {
	return {
		programSlug,
		reviewGuide: loadProgramReviewGuide(db, programSlug),
		styleProfile: loadReviewerStyleProfile(db, reviewerId)
	};
}
