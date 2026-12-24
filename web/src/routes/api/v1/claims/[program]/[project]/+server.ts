import type { RequestHandler } from './$types';
import { requireReviewerAuth } from '#lib/server/auth';
import { getCoordinator, handleCoordinatorError } from '#lib/server/runtime';

export const DELETE: RequestHandler = async ({ request, params }) => {
	const { db, coordinator } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	try {
		const released = coordinator.releaseClaim(
			params.program,
			params.project,
			authRes.auth.reviewerId
		);
		return Response.json({ ok: true, released });
	} catch (err) {
		return handleCoordinatorError(err);
	}
};
