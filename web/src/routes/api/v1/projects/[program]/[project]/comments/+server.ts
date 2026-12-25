import type { RequestHandler } from './$types';
import { requireReviewerAuth } from '#lib/server/auth';
import { listReviewerComments } from '#lib/server/review';
import { getCoordinator } from '#lib/server/runtime';

export const GET: RequestHandler = async ({ request, params }) => {
	const { db } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const comments = listReviewerComments(db, params.program, params.project);
	return Response.json({ ok: true, comments });
};
