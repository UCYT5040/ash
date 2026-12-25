import { error, redirect } from '@sveltejs/kit';
import type { LayoutServerLoad } from './$types';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import {
	countCompletedSteps,
	getOwnedDraft,
	missingRequiredStepLabels
} from '#lib/server/onboarding';

export const load: LayoutServerLoad = async ({ locals, params, request }) => {
	const { user } = await requireAuthenticatedReviewer(locals, request);
	const db = await getDb();

	const draft = getOwnedDraft(db, params.draftId, user.id);
	if (!draft) {
		throw error(404, 'Daemon onboarding session not found.');
	}
	if (draft.status !== 'in_progress') {
		throw redirect(302, '/dashboard/daemons');
	}

	return {
		draft,
		completedCount: countCompletedSteps(draft.steps),
		missingRequiredSteps: missingRequiredStepLabels(draft.steps)
	};
};
