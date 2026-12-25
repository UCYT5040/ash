import type { RequestHandler } from './$types';
import { requireReviewerAuth } from '#lib/server/auth';
import { loadLearningContext } from '#lib/server/learning';
import { getCoordinator } from '#lib/server/runtime';

export const GET: RequestHandler = async ({ request, url }) => {
	const { db } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const programSlug = url.searchParams.get('program')?.trim() || '*';
	const context = loadLearningContext(db, authRes.auth.reviewerId, programSlug);
	return Response.json({ ok: true, context });
};
