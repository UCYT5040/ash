import { ReviewerStyleProfileSchema } from '@ash/shared';
import type { RequestHandler } from './$types';
import { requireReviewerAuth } from '#lib/server/auth';
import { loadReviewerStyleProfile, saveReviewerStyleProfile } from '#lib/server/learning';
import { getCoordinator, parseJsonBody } from '#lib/server/runtime';

export const GET: RequestHandler = async ({ request }) => {
	const { db } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const styleProfile = loadReviewerStyleProfile(db, authRes.auth.reviewerId);
	return Response.json({ ok: true, styleProfile });
};

export const PUT: RequestHandler = async ({ request }) => {
	const { db } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const bodyRes = await parseJsonBody(request, ReviewerStyleProfileSchema);
	if (!bodyRes.ok) return bodyRes.response;

	const saved = saveReviewerStyleProfile(db, authRes.auth.reviewerId, bodyRes.data);
	return Response.json({ ok: true, styleProfile: saved });
};
