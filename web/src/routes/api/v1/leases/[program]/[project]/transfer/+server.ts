import { LeaseTransferRequestSchema } from '@ash/shared';
import type { RequestHandler } from './$types';
import { requireReviewerAuth } from '#lib/server/auth';
import { getCoordinator, handleCoordinatorError, parseJsonBody } from '#lib/server/runtime';

export const POST: RequestHandler = async ({ request, params }) => {
	const { db, coordinator } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const bodyRes = await parseJsonBody(request, LeaseTransferRequestSchema);
	if (!bodyRes.ok) return bodyRes.response;

	try {
		const outcome = coordinator.transferLease(
			params.program,
			params.project,
			bodyRes.data,
			authRes.auth.reviewerId
		);
		return Response.json(outcome, { status: outcome.transferred ? 200 : 409 });
	} catch (err) {
		return handleCoordinatorError(err);
	}
};
