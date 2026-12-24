import type { RequestHandler } from './$types';
import { requireReviewerAuth } from '#lib/server/auth';
import { getCoordinator, handleCoordinatorError } from '#lib/server/runtime';

export const GET: RequestHandler = async ({ request, params }) => {
	const { db, coordinator } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	try {
		const entries = coordinator.getTranscript(params.sessionId);
		return Response.json({ sessionId: params.sessionId, entries });
	} catch (err) {
		return handleCoordinatorError(err);
	}
};
