import { z } from 'zod';
import type { RequestHandler } from './$types';
import { markEditLogsAnalyzed } from '#lib/server/activity';
import { requireReviewerAuth } from '#lib/server/auth';
import { getCoordinator, parseJsonBody } from '#lib/server/runtime';

const markAnalyzedSchema = z.object({
	editIds: z.array(z.string().min(1)),
	changeSummary: z.string().optional()
});

export const POST: RequestHandler = async ({ request }) => {
	const { db } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const bodyRes = await parseJsonBody(request, markAnalyzedSchema);
	if (!bodyRes.ok) return bodyRes.response;

	const marked = markEditLogsAnalyzed(db, authRes.auth.reviewerId, bodyRes.data.editIds, {
		changeSummary: bodyRes.data.changeSummary
	});
	return Response.json({ ok: true, marked });
};
