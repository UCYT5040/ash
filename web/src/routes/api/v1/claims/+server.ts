import { ReviewerClaimRequestSchema } from '@ash/shared';
import type { RequestHandler } from './$types';
import { requireReviewerAuth } from '#lib/server/auth';
import {
	assertReviewerMatches,
	getCoordinator,
	handleCoordinatorError,
	parseJsonBody
} from '#lib/server/runtime';

export const POST: RequestHandler = async ({ request }) => {
	const { db, coordinator } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const bodyRes = await parseJsonBody(request, ReviewerClaimRequestSchema);
	if (!bodyRes.ok) return bodyRes.response;

	const mismatch = assertReviewerMatches(bodyRes.data.reviewerId, authRes.auth.reviewerId);
	if (mismatch) return mismatch;

	try {
		const outcome = coordinator.claimProject(bodyRes.data);
		return Response.json(outcome, { status: outcome.claimed ? 200 : 409 });
	} catch (err) {
		return handleCoordinatorError(err);
	}
};
