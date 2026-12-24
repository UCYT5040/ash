import { LeaseReleaseRequestSchema } from '@ash/shared';
import type { RequestHandler } from './$types';
import { requireReviewerAuth } from '#lib/server/auth';
import { getCoordinator, handleCoordinatorError, parseJsonBody } from '#lib/server/runtime';

export const POST: RequestHandler = async ({ request, params }) => {
	const { db, coordinator } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const bodyRes = await parseJsonBody(request, LeaseReleaseRequestSchema);
	if (!bodyRes.ok) return bodyRes.response;

	try {
		const lease = coordinator.releaseLease(params.program, params.project, bodyRes.data);
		return Response.json({ ok: true, lease });
	} catch (err) {
		return handleCoordinatorError(err);
	}
};
