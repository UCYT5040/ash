import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import { submitOnboardingDraft, updateDraftStep } from '#lib/server/onboarding';

export const load: PageServerLoad = async ({ parent }) => {
	const { draft } = await parent();
	if (!draft.steps.pair.completed) {
		throw redirect(302, `/daemons/onboarding/${draft.draftId}/pair`);
	}
	return {};
};

function parseRunnerFields(formData: FormData) {
	return {
		backend: String(formData.get('backend') ?? '').trim() || undefined,
		browser: String(formData.get('browser') ?? '').trim() || undefined,
		bottleName: String(formData.get('bottleName') ?? '').trim() || undefined
	};
}

export const actions: Actions = {
	saveOnly: async ({ locals, params, request }) => {
		const { user } = await requireAuthenticatedReviewer(locals, request);
		const fields = parseRunnerFields(await request.formData());

		const db = await getDb();
		const res = updateDraftStep(db, params.draftId, user.id, (steps) => ({
			...steps,
			runner: {
				completed: true,
				...fields
			}
		}));
		if (!res.ok) return fail(400, { error: res.error });
		return { ok: true };
	},
	saveAndSubmit: async ({ locals, params, request }) => {
		const { user } = await requireAuthenticatedReviewer(locals, request);
		const fields = parseRunnerFields(await request.formData());

		const db = await getDb();
		const saveRes = updateDraftStep(db, params.draftId, user.id, (steps) => ({
			...steps,
			runner: {
				completed: true,
				...fields
			}
		}));
		if (!saveRes.ok) return fail(400, { error: saveRes.error });

		const submitRes = submitOnboardingDraft(db, params.draftId, user.id);
		if (!submitRes.ok) return fail(400, { error: submitRes.error });

		throw redirect(303, '/dashboard/daemons?onboarded=1');
	}
};
