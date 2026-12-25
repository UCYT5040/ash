import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { logActivity } from '#lib/server/activity';
import { CoordinatorService } from '#lib/server/coordinator';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import { upsertUserDaemonLink } from '#lib/server/onboarding';
import { ReviewFeedbackStateSchema } from '#lib/feedback';
import {
	addReviewerComment,
	clearReviewFeedback,
	deleteReviewerComment,
	editReviewerComment,
	saveReviewFeedback
} from '#lib/server/review';

export const load: PageServerLoad = ({ params }) => {
	throw redirect(
		302,
		`/review/${encodeURIComponent(params.program)}/${encodeURIComponent(params.id)}/overview`
	);
};

export const actions: Actions = {
	releaseClaim: async ({ locals, params, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const db = await getDb();
		const coordinator = new CoordinatorService(db);
		coordinator.releaseClaim(params.program, params.id, reviewerId);
		logActivity(db, {
			reviewerId,
			action: 'claim.released',
			targetType: 'reviewer_claim',
			targetId: `${params.program}/${params.id}`,
			programSlug: params.program,
			projectId: params.id
		});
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
		logActivity(db, {
			reviewerId,
			action: 'claim.acquired',
			targetType: 'reviewer_claim',
			targetId: `${params.program}/${params.id}`,
			programSlug: params.program,
			projectId: params.id
		});
		return { ok: true };
	},
	takeoverTriage: async ({ locals, params, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const targetDaemonId = String(formData.get('daemonId') ?? '').trim();
		const db = await getDb();
		const coordinator = new CoordinatorService(db);

		coordinator.claimProject(
			{
				reviewerId,
				programSlug: params.program,
				projectId: params.id
			},
			new Date(),
			true
		);
		logActivity(db, {
			reviewerId,
			action: 'claim.taken_over',
			targetType: 'reviewer_claim',
			targetId: `${params.program}/${params.id}`,
			programSlug: params.program,
			projectId: params.id
		});

		const snap = coordinator.getProjectSnapshot(params.program, params.id);
		if (snap.assignment.daemonLease && targetDaemonId) {
			coordinator.transferLease(
				params.program,
				params.id,
				{
					targetDaemonId,
					targetReviewerId: reviewerId,
					force: true,
					reason: 'Reviewer took over triage from dashboard'
				},
				reviewerId
			);
			logActivity(db, {
				reviewerId,
				action: 'lease.transferred',
				targetType: 'daemon_lease',
				targetId: `${params.program}/${params.id}`,
				programSlug: params.program,
				projectId: params.id,
				details: { targetDaemonId }
			});
		}

		return { ok: true };
	},
	clearCache: async ({ locals, params, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const db = await getDb();
		const coordinator = new CoordinatorService(db);
		const deleted = coordinator.clearProjectCache(params.program, params.id);
		logActivity(db, {
			reviewerId,
			action: 'cache.cleared',
			targetType: 'project_cache',
			targetId: `${params.program}/${params.id}`,
			programSlug: params.program,
			projectId: params.id,
			details: deleted
		});
		return { ok: true, deleted };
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
	},
	addComment: async ({ locals, params, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const body = String(formData.get('body') ?? '').trim();
		if (!body) return fail(400, { error: 'Comment cannot be empty.' });
		if (body.length > 4000) return fail(400, { error: 'Comment must be 4000 characters or fewer.' });

		const db = await getDb();
		const comment = addReviewerComment(db, {
			programSlug: params.program,
			projectId: params.id,
			authorReviewerId: reviewerId,
			body
		});
		return { ok: true, comment };
	},
	editComment: async ({ locals, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const commentId = String(formData.get('commentId') ?? '').trim();
		const body = String(formData.get('body') ?? '').trim();
		if (!commentId) return fail(400, { error: 'Missing comment ID.' });
		if (!body) return fail(400, { error: 'Comment cannot be empty.' });
		if (body.length > 4000) return fail(400, { error: 'Comment must be 4000 characters or fewer.' });

		const db = await getDb();
		const updated = editReviewerComment(db, {
			commentId,
			actorReviewerId: reviewerId,
			body
		});
		if (!updated) return fail(403, { error: 'Comment not found or you are not the author.' });
		return { ok: true, comment: updated };
	},
	deleteComment: async ({ locals, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const commentId = String(formData.get('commentId') ?? '').trim();
		if (!commentId) return fail(400, { error: 'Missing comment ID.' });

		const db = await getDb();
		const deleted = deleteReviewerComment(db, {
			commentId,
			actorReviewerId: reviewerId
		});
		if (!deleted) return fail(403, { error: 'Comment not found or you are not the author.' });
		return { ok: true };
	}
};
