import { fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import { updateDraftStep, upsertProgramNames } from '#lib/server/onboarding';

function parseProgramNames(formData: FormData): Record<string, string> {
	const raw = String(formData.get('programNamesJson') ?? '').trim();
	if (!raw) return {};
	try {
		const parsed = JSON.parse(raw) as unknown;
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
		const result: Record<string, string> = {};
		for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
			if (typeof v === 'string') result[k] = v;
		}
		return result;
	} catch {
		return {};
	}
}

export const load: PageServerLoad = async ({ parent }) => {
	const { draft } = await parent();
	if (!draft.steps.pair.completed) {
		throw redirect(302, `/daemons/onboarding/${draft.draftId}/pair`);
	}
	return {};
};

export const actions: Actions = {
	verifyAri: async ({ locals, params, request }) => {
		const { user } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const ariBaseUrl = String(formData.get('ariBaseUrl') ?? '').trim() || undefined;
		const cookieConfigured = formData.get('cookieConfigured') === 'true';

		const db = await getDb();
		upsertProgramNames(db, parseProgramNames(formData));
		const res = updateDraftStep(db, params.draftId, user.id, (steps) => ({
			...steps,
			ari: {
				...steps.ari,
				cookieConfigured: cookieConfigured || steps.ari.cookieConfigured,
				...(ariBaseUrl ? { ariBaseUrl } : {})
			}
		}));
		if (!res.ok) return fail(400, { error: res.error });
		return { ok: true };
	},
	savePrograms: async ({ locals, params, request }) => {
		const { user } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const ariBaseUrl = String(formData.get('ariBaseUrl') ?? '').trim() || undefined;
		const defaultProgram = String(formData.get('defaultProgram') ?? '').trim() || undefined;
		const rawConcurrency = Number.parseInt(
			String(formData.get('backgroundTriageConcurrency') ?? '0'),
			10
		);
		const concurrency = Number.isFinite(rawConcurrency)
			? Math.min(8, Math.max(0, rawConcurrency))
			: 0;

		let enrolledPrograms: string[] = [];
		try {
			const parsed = JSON.parse(String(formData.get('enrolledProgramsJson') ?? '[]'));
			if (Array.isArray(parsed)) {
				enrolledPrograms = [
					...new Set(parsed.filter((p): p is string => typeof p === 'string' && p.trim().length > 0))
				];
			}
		} catch {
			enrolledPrograms = [];
		}

		const db = await getDb();
		upsertProgramNames(db, parseProgramNames(formData));
		const res = updateDraftStep(db, params.draftId, user.id, (steps) => ({
			...steps,
			ari: {
				completed: true,
				cookieConfigured: true,
				ariBaseUrl: ariBaseUrl ?? steps.ari.ariBaseUrl,
				enrolledPrograms,
				defaultProgram,
				backgroundTriageConcurrency: concurrency
			}
		}));
		if (!res.ok) return fail(400, { error: res.error });
		throw redirect(303, `/daemons/onboarding/${params.draftId}/acp`);
	}
};
