import type { RequestHandler } from './$types';
import { requireReviewerAuth } from '#lib/server/auth';
import { getCoordinator, handleCoordinatorError } from '#lib/server/runtime';

export const GET: RequestHandler = async ({ request, url }) => {
	const { db, coordinator } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const programSlug = url.searchParams.get('program')?.trim() || undefined;
	try {
		return Response.json({ assignments: coordinator.listAssignments(programSlug) });
	} catch (err) {
		return handleCoordinatorError(err);
	}
};
