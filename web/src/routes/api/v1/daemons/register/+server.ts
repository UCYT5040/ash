import { DaemonRegisterRequestSchema } from '@ash/shared';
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

	const bodyRes = await parseJsonBody(request, DaemonRegisterRequestSchema);
	if (!bodyRes.ok) return bodyRes.response;

	const mismatch = assertReviewerMatches(bodyRes.data.reviewerId, authRes.auth.reviewerId);
	if (mismatch) return mismatch;

	try {
		return Response.json(coordinator.registerDaemon(bodyRes.data));
	} catch (err) {
		return handleCoordinatorError(err);
	}
};
