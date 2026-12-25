import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import {
	cancelOnboardingDraft,
	countCompletedSteps,
	listDaemonsForDirectory,
	listInProgressDraftsForUser
} from '#lib/server/onboarding';

export const load: PageServerLoad = async ({ locals, request }) => {
	const { user, reviewerId } = await requireAuthenticatedReviewer(locals, request);
	const db = await getDb();

	const daemons = listDaemonsForDirectory(db, reviewerId);
	const inProgressDrafts = listInProgressDraftsForUser(db, user.id).map((d) => ({
		draftId: d.draftId,
		daemonId: d.daemonId,
		paired: d.steps.pair.completed,
		completedCount: countCompletedSteps(d.steps),
		resumeHref: `/daemons/onboarding/${d.draftId}/${d.steps.pair.completed ? 'ari' : 'pair'}`,
		updatedAt: d.updatedAt
	}));

	return {
		daemons,
		inProgressDrafts
	};
};

export const actions: Actions = {
	discardDraft: async ({ locals, request }) => {
		const { user } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const draftId = String(formData.get('draftId') ?? '').trim();
		if (!draftId) {
			return fail(400, { error: 'Missing draft ID.' });
		}
		const db = await getDb();
		const result = cancelOnboardingDraft(db, draftId, user.id);
		if (!result.ok) {
			return fail(404, { error: result.error });
		}
		return { ok: true };
	}
};
