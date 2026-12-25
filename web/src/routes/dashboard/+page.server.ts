import type { PageServerLoad } from './$types';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import { loadDashboardHomeStats } from '#lib/server/stats';

export const load: PageServerLoad = async ({ locals, request }) => {
	const { user, reviewerId } = await requireAuthenticatedReviewer(locals, request);
	const db = await getDb();

	return loadDashboardHomeStats(db, {
		userId: user.id,
		reviewerId
	});
};
