import {
	defaultRejectMessagesConfig,
	RejectMessagesConfigSchema,
	resolveRejectMessagesConfig
} from '@ash/shared';
import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import { loadReviewerPreferences, saveReviewerPreferences } from '#lib/server/preferences';

export const load: PageServerLoad = async ({ locals, request }) => {
	const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
	const db = await getDb();

	return {
		preferences: loadReviewerPreferences(db, reviewerId)
	};
};

export const actions: Actions = {
	saveRejectMessages: async ({ locals, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const rawJson = String(formData.get('configJson') ?? '').trim();
		if (!rawJson) {
			return fail(400, { error: 'Missing reject messages configuration.' });
		}

		let parsedJson: unknown;
		try {
			parsedJson = JSON.parse(rawJson);
		} catch {
			return fail(400, { error: 'Invalid configuration JSON.' });
		}

		const parsed = RejectMessagesConfigSchema.safeParse(parsedJson);
		if (!parsed.success) {
			return fail(400, { error: 'Reject messages configuration is invalid.' });
		}

		const db = await getDb();
		const existing = loadReviewerPreferences(db, reviewerId);
		const saved = saveReviewerPreferences(db, reviewerId, {
			...existing,
			rejectMessages: resolveRejectMessagesConfig(parsed.data)
		});
		return { ok: true, preferences: saved };
	},

	resetRejectMessages: async ({ locals, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const db = await getDb();
		const existing = loadReviewerPreferences(db, reviewerId);
		const saved = saveReviewerPreferences(db, reviewerId, {
			...existing,
			rejectMessages: defaultRejectMessagesConfig()
		});
		return { ok: true, preferences: saved };
	}
};
