import { AuditUploadRequestSchema } from '@ash/shared';
import type { RequestHandler } from './$types';
import { requireReviewerAuth } from '#lib/server/auth';
import { getCoordinator, handleCoordinatorError, parseJsonBody } from '#lib/server/runtime';

export const POST: RequestHandler = async ({ request }) => {
	const { db, coordinator } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const bodyRes = await parseJsonBody(request, AuditUploadRequestSchema);
	if (!bodyRes.ok) return bodyRes.response;

	try {
		coordinator.saveAudit(bodyRes.data);
		return Response.json({ ok: true, fingerprint: bodyRes.data.fingerprint });
	} catch (err) {
		return handleCoordinatorError(err);
	}
};
