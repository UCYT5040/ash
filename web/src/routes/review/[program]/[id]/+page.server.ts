import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { CoordinatorService } from '#lib/server/coordinator';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import { upsertUserDaemonLink } from '#lib/server/onboarding';
import { ReviewFeedbackStateSchema } from '#lib/feedback';
import { clearReviewFeedback, saveReviewFeedback } from '#lib/server/review';

export const load: PageServerLoad = ({ params }) => {
	throw redirect(
		302,
		`/review/${encodeURIComponent(params.program)}/${encodeURIComponent(params.id)}/checks`
	);
};

export const actions: Actions = {
	releaseClaim: async ({ locals, params, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const db = await getDb();
		const coordinator = new CoordinatorService(db);
		coordinator.releaseClaim(params.program, params.id, reviewerId);
		throw redirect(303, '/dashboard/queue');
	},
	claim: async ({ locals, params, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const db = await getDb();
		const coordinator = new CoordinatorService(db);
		coordinator.claimProject({
			reviewerId,
			programSlug: params.program,
			projectId: params.id
		});
		return { ok: true };
	},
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
		if (!res.ok) return fail(400, { error: res.error });
		return { ok: true };
	},
	saveFeedback: async ({ locals, params, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const raw = String(formData.get('feedbackJson') ?? '').trim();
		if (!raw) return fail(400, { error: 'Missing feedback payload.' });

		let parsedJson: unknown;
		try {
			parsedJson = JSON.parse(raw);
		} catch {
			return fail(400, { error: 'Invalid feedback JSON.' });
		}
		const validated = ReviewFeedbackStateSchema.safeParse(parsedJson);
		if (!validated.success) {
			return fail(400, { error: 'Invalid feedback format.' });
		}

		const db = await getDb();
		const saved = saveReviewFeedback(db, {
			programSlug: params.program,
			projectId: params.id,
			reviewerId,
			feedback: validated.data
		});
		return { ok: true, feedback: saved };
	},
	clearFeedback: async ({ locals, params, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const db = await getDb();
		clearReviewFeedback(db, {
			programSlug: params.program,
			projectId: params.id,
			reviewerId
		});
		return { ok: true };
	}
};
