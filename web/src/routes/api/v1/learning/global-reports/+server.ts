import { GlobalCheckReportCreateSchema, globalCheckReportStatusSchema } from '@ash/shared';
import type { RequestHandler } from './$types';
import { createGlobalCheckReport, listGlobalCheckReports } from '#lib/server/activity';
import { requireReviewerAuth } from '#lib/server/auth';
import { getCoordinator, parseJsonBody } from '#lib/server/runtime';

export const GET: RequestHandler = async ({ request, url }) => {
	const { db } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const rawStatus = url.searchParams.get('status')?.trim();
	const parsedStatus = rawStatus && rawStatus !== 'all' ? globalCheckReportStatusSchema.safeParse(rawStatus) : null;
	const status = parsedStatus?.success ? parsedStatus.data : 'all';

	const reports = listGlobalCheckReports(db, { status });
	return Response.json({ ok: true, reports });
};

export const POST: RequestHandler = async ({ request }) => {
	const { db } = await getCoordinator();
	const authRes = requireReviewerAuth(request, db);
	if (!authRes.ok) return authRes.response;

	const bodyRes = await parseJsonBody(request, GlobalCheckReportCreateSchema);
	if (!bodyRes.ok) return bodyRes.response;

	const report = createGlobalCheckReport(db, authRes.auth.reviewerId, bodyRes.data);
	return Response.json({ ok: true, report }, { status: 201 });
};
