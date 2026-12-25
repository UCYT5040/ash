import { DEFAULT_REVIEW_GUIDE_MARKDOWN, ReviewerStyleProfileSchema } from '@ash/shared';
import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '#lib/server/db';
import { daemons, programNames } from '#lib/server/db/schema';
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

	return {
		styleProfile,
		reviewGuides,
		defaultGuide: DEFAULT_REVIEW_GUIDE_MARKDOWN,
		knownPrograms,
		daemonLinks,
		hasRegisteredDaemons: allDaemons.length > 0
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
		await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const programSlug = String(formData.get('programSlug') ?? '*').trim() || '*';
		const db = await getDb();
		resetProgramReviewGuide(db, programSlug);
		return { ok: true };
	}
};
