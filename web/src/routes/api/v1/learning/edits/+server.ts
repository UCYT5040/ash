import type { RequestHandler } from './$types';
import { listReviewerEditLogs } from '#lib/server/activity';
import { requireReviewerAuth } from '#lib/server/auth';
import { getCoordinator } from '#lib/server/runtime';

export const GET: RequestHandler = async ({ request, url }) => {
	const { db } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const rawLimit = Number.parseInt(url.searchParams.get('limit') ?? '20', 10);
	const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(rawLimit, 1), 50) : 20;
	const onlyUnanalyzed = url.searchParams.get('onlyUnanalyzed') === 'true';

	const edits = listReviewerEditLogs(db, authRes.auth.reviewerId, { limit, onlyUnanalyzed });
	return Response.json({ ok: true, edits });
};
