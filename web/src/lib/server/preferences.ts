import {
	ReviewerPreferencesSchema,
	resolveReviewerPreferences,
	type ReviewerPreferences
} from '@ash/shared';
import { eq } from 'drizzle-orm';
import type { CoordinatorDb } from './db';
import { reviewerPreferences } from './db/schema';

export function loadReviewerPreferences(db: CoordinatorDb, reviewerId: string): ReviewerPreferences {
	const row = db
		.select({ payloadJson: reviewerPreferences.payloadJson })
		.from(reviewerPreferences)
		.where(eq(reviewerPreferences.reviewerId, reviewerId))
		.get();

	if (!row) {
		return resolveReviewerPreferences(null);
	}

	try {
		const parsed = JSON.parse(row.payloadJson) as Partial<ReviewerPreferences>;
		return resolveReviewerPreferences(parsed);
	} catch {
		return resolveReviewerPreferences(null);
	}
}

export function saveReviewerPreferences(
	db: CoordinatorDb,
	reviewerId: string,
	prefs: ReviewerPreferences,
	now: Date = new Date()
): ReviewerPreferences {
	const validated = ReviewerPreferencesSchema.parse(resolveReviewerPreferences(prefs));
	const updatedAt = now.toISOString();

	db.insert(reviewerPreferences)
		.values({
			reviewerId,
			payloadJson: JSON.stringify(validated),
			updatedAt
		})
		.onConflictDoUpdate({
			target: reviewerPreferences.reviewerId,
			set: {
				payloadJson: JSON.stringify(validated),
				updatedAt
			}
		})
		.run();

	return validated;
}
