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
	saveProviderKey: async ({ locals, params, request }) => {
		const { user } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const mode = String(formData.get('mode') ?? '').trim();

		const db = await getDb();
		if (mode === 'disabled') {
			const res = updateDraftStep(db, params.draftId, user.id, (steps) => ({
				...steps,
				decisions: {
					completed: true,
					mode: 'disabled'
				}
			}));
			if (!res.ok) return fail(400, { error: res.error });
			throw redirect(303, `/daemons/onboarding/${params.draftId}/runner`);
		}

		if (mode !== 'jev' && mode !== 'gemini') {
			return fail(400, { error: 'Invalid Decisions AI mode.' });
		}

		const res = updateDraftStep(db, params.draftId, user.id, (steps) => ({
			...steps,
			decisions: {
				...steps.decisions,
				mode
			}
		}));
		if (!res.ok) return fail(400, { error: res.error });
		return { ok: true };
	},
	saveDecisions: async ({ locals, params, request }) => {
		const { user } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const mode = String(formData.get('mode') ?? '').trim();
		if (mode !== 'jev' && mode !== 'gemini') {
			return fail(400, { error: 'Invalid Decisions AI provider.' });
		}
		const endpoint = String(formData.get('endpoint') ?? '').trim() || undefined;
		const model = String(formData.get('model') ?? '').trim() || undefined;

		const db = await getDb();
		const res = updateDraftStep(db, params.draftId, user.id, (steps) => ({
			...steps,
			decisions: {
				completed: true,
				mode,
				endpoint,
				model
			}
		}));
		if (!res.ok) return fail(400, { error: res.error });
		throw redirect(303, `/daemons/onboarding/${params.draftId}/runner`);
	}
};
