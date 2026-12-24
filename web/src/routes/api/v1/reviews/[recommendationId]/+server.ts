import { HumanReviewSchema } from '@ash/shared';
import type { RequestHandler } from './$types';
import { requireReviewerAuth } from '#lib/server/auth';
import {
	assertReviewerMatches,
	getCoordinator,
	handleCoordinatorError,
	parseJsonBody
} from '#lib/server/runtime';

export const PUT: RequestHandler = async ({ request, params }) => {
	const { db, coordinator } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const bodyRes = await parseJsonBody(request, HumanReviewSchema);
	if (!bodyRes.ok) return bodyRes.response;

	if (bodyRes.data.recommendationId !== params.recommendationId) {
		return Response.json(
			{ error: 'recommendationId in body must match URL parameter.' },
			{ status: 400 }
		);
	}

	const mismatch = assertReviewerMatches(bodyRes.data.reviewerId, authRes.auth.reviewerId);
	if (mismatch) return mismatch;

	try {
		const review = coordinator.upsertHumanReview(bodyRes.data);
		return Response.json({ ok: true, review });
	} catch (err) {
		return handleCoordinatorError(err);
	}
};
