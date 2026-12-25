import type { LayoutServerLoad } from './$types';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import { loadReviewLayoutData } from '#lib/server/review';

export const load: LayoutServerLoad = async ({ locals, params, request }) => {
	const { user, reviewerId } = await requireAuthenticatedReviewer(locals, request);
	const db = await getDb();

	return loadReviewLayoutData(db, {
		userId: user.id,
		reviewerId,
		programSlug: params.program,
		projectId: params.id,
		autoClaim: true
	});
};
