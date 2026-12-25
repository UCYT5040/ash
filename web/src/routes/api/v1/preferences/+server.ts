import type { RequestHandler } from './$types';
import { requireReviewerAuth } from '#lib/server/auth';
import { loadReviewerPreferences } from '#lib/server/preferences';
import { getCoordinator } from '#lib/server/runtime';

export const GET: RequestHandler = async ({ request }) => {
	const { db } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const preferences = loadReviewerPreferences(db, authRes.auth.reviewerId);
	return Response.json({ ok: true, preferences });
};
