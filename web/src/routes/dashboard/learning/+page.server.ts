import {
	DEFAULT_REVIEW_GUIDE_MARKDOWN,
	globalCheckReportStatusSchema,
	ReviewerStyleProfileSchema
} from '@ash/shared';
import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import {
	getReviewerEditStats,
	listGlobalCheckReports,
	listReviewerEditLogs,
	updateGlobalCheckReportStatus
} from '#lib/server/activity';
import { getDb } from '#lib/server/db';
import { daemons, programNames, user as userTable } from '#lib/server/db/schema';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import {
	clearReviewerStyleProfile,
	listProgramReviewGuides,
	loadReviewerStyleProfile,
	resetProgramReviewGuide,
	saveProgramReviewGuide,
	saveReviewerStyleProfile
} from '#lib/server/learning';
import { listUserDaemonLinks, upsertUserDaemonLink } from '#lib/server/onboarding';

export const load: PageServerLoad = async ({ locals, request }) => {
	const { user, reviewerId } = await requireAuthenticatedReviewer(locals, request);
	const db = await getDb();

	const styleProfile = loadReviewerStyleProfile(db, reviewerId);
	const reviewGuides = listProgramReviewGuides(db);
	const daemonLinks = listUserDaemonLinks(db, user.id);
	const allDaemons = db.select({ daemonId: daemons.daemonId }).from(daemons).all();
	const names = db.select().from(programNames).all();
	const knownPrograms = names
		.map((n) => ({ id: n.programId, name: n.name }))
		.sort((a, b) => a.name.localeCompare(b.name));

	const recentEdits = listReviewerEditLogs(db, reviewerId, { limit: 40 });
	const editStats = getReviewerEditStats(db, reviewerId);
	const globalReports = listGlobalCheckReports(db, { status: 'all', limit: 200 });

	const users = db
		.select({ id: userTable.id, name: userTable.name, slackId: userTable.slackId })
		.from(userTable)
		.all();
	const reviewerNames: Record<string, string> = {};
	for (const u of users) {
		reviewerNames[u.id] = u.name;
		if (u.slackId) reviewerNames[u.slackId] = u.name;
	}

	return {
		styleProfile,
		reviewGuides,
		defaultGuide: DEFAULT_REVIEW_GUIDE_MARKDOWN,
		knownPrograms,
		daemonLinks,
		hasRegisteredDaemons: allDaemons.length > 0,
		recentEdits,
		editStats,
		globalReports,
		reviewerNames
	};
};

export const actions: Actions = {
	connectDaemon: async ({ locals, request }) => {
		const { user } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const daemonId = String(formData.get('daemonId') ?? '').trim();
		const daemonUrl = String(formData.get('daemonUrl') ?? '').trim();
		const daemonToken = String(formData.get('daemonToken') ?? '').trim();

		const db = await getDb();
		const res = upsertUserDaemonLink(db, {
			userId: user.id,
			daemonId,
			daemonUrl,
			daemonToken
		});
		if (!res.ok) {
			return fail(400, { error: res.error });
		}
		return { ok: true };
	},

	saveStyleProfile: async ({ locals, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const raw = String(formData.get('profileJson') ?? '').trim();
		if (!raw) return fail(400, { error: 'Missing style profile payload.' });

		let parsedJson: unknown;
		try {
			parsedJson = JSON.parse(raw);
		} catch {
			return fail(400, { error: 'Invalid style profile JSON.' });
		}

		const parsed = ReviewerStyleProfileSchema.safeParse(parsedJson);
		if (!parsed.success) {
			return fail(400, { error: 'Style profile payload is invalid.' });
		}

		const db = await getDb();
		const saved = saveReviewerStyleProfile(db, reviewerId, parsed.data);
		return { ok: true, styleProfile: saved };
	},

	clearStyleProfile: async ({ locals, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const db = await getDb();
		clearReviewerStyleProfile(db, reviewerId);
		return { ok: true };
	},

	saveReviewGuide: async ({ locals, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const programSlug = String(formData.get('programSlug') ?? '*').trim() || '*';
		const content = String(formData.get('content') ?? '').trim();
		if (!content) {
			return fail(400, { error: 'Review guide cannot be empty.' });
		}

		const db = await getDb();
		const saved = saveProgramReviewGuide(db, programSlug, content, reviewerId);
		return { ok: true, guide: saved };
	},

	resetReviewGuide: async ({ locals, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const programSlug = String(formData.get('programSlug') ?? '*').trim() || '*';
		const db = await getDb();
		resetProgramReviewGuide(db, programSlug, reviewerId);
		return { ok: true };
	},

	updateGlobalReport: async ({ locals, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const reportId = String(formData.get('reportId') ?? '').trim();
		const rawStatus = String(formData.get('status') ?? '').trim();
		const resolutionNote = String(formData.get('resolutionNote') ?? '').trim();

		if (!reportId) return fail(400, { error: 'Missing report ID.' });
		const parsedStatus = globalCheckReportStatusSchema.safeParse(rawStatus);
		if (!parsedStatus.success) {
			return fail(400, { error: 'Invalid status.' });
		}

		const db = await getDb();
		const updated = updateGlobalCheckReportStatus(db, {
			reportId,
			actorReviewerId: reviewerId,
			status: parsedStatus.data,
			resolutionNote: resolutionNote || undefined
		});
		if (!updated) {
			return fail(404, { error: 'Report not found.' });
		}
		return { ok: true, report: updated };
	}
};
