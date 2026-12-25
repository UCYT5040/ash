import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import { updateDraftStep } from '#lib/server/onboarding';

export const load: PageServerLoad = async ({ parent }) => {
	const { draft } = await parent();
	if (!draft.steps.pair.completed) {
		throw redirect(302, `/daemons/onboarding/${draft.draftId}/pair`);
	}
	return {};
};

export const actions: Actions = {
	selectProvider: async ({ locals, params, request }) => {
		const { user } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const provider = String(formData.get('provider') ?? '').trim();
		if (!provider) return fail(400, { error: 'Provider is required.' });

		const db = await getDb();
		const res = updateDraftStep(db, params.draftId, user.id, (steps) => ({
			...steps,
			acp: {
				...steps.acp,
				provider
			}
		}));
		if (!res.ok) return fail(400, { error: res.error });
		return { ok: true };
	},
	saveAcp: async ({ locals, params, request }) => {
		const { user } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const provider = String(formData.get('provider') ?? '').trim();
		const model = String(formData.get('model') ?? '').trim();
		if (!provider || !model) {
			return fail(400, { error: 'Both ACP provider and model are required.' });
		}

		const db = await getDb();
		const res = updateDraftStep(db, params.draftId, user.id, (steps) => ({
			...steps,
			acp: {
				completed: true,
				provider,
				model
			}
		}));
		if (!res.ok) return fail(400, { error: res.error });
		throw redirect(303, `/daemons/onboarding/${params.draftId}/decisions`);
	}
};
