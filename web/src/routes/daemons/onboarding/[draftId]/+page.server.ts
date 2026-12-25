import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import {
	cancelOnboardingDraft,
	getOwnedDraft,
	submitOnboardingDraft
} from '#lib/server/onboarding';

export const load: PageServerLoad = async ({ locals, params, request }) => {
	const { user } = await requireAuthenticatedReviewer(locals, request);
	const db = await getDb();
	const draft = getOwnedDraft(db, params.draftId, user.id);
	if (!draft) {
		throw error(404, 'Daemon onboarding session not found.');
	}
	if (draft.status !== 'in_progress') {
		throw redirect(302, '/dashboard/daemons');
	}
	throw redirect(
		302,
		`/daemons/onboarding/${draft.draftId}/${draft.steps.pair.completed ? 'ari' : 'pair'}`
	);
};

export const actions: Actions = {
	cancel: async ({ locals, params, request }) => {
		const { user } = await requireAuthenticatedReviewer(locals, request);
		const db = await getDb();
		cancelOnboardingDraft(db, params.draftId, user.id);
		throw redirect(303, '/dashboard/daemons');
	},
	submit: async ({ locals, params, request }) => {
		const { user } = await requireAuthenticatedReviewer(locals, request);
		const db = await getDb();
		const res = submitOnboardingDraft(db, params.draftId, user.id);
		if (!res.ok) {
			return fail(400, { error: res.error });
		}
		throw redirect(303, '/dashboard/daemons?onboarded=1');
	}
};
