import { fail, redirect } from '@sveltejs/kit';
import type { Actions } from './$types';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import {
	completePairStep,
	upsertProgramNames,
	type PreconfiguredCliSummary
} from '#lib/server/onboarding';

export const actions: Actions = {
	completePair: async ({ locals, params, request }) => {
		const { user } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();

		const daemonId = String(formData.get('daemonId') ?? '').trim();
		const daemonUrl = String(formData.get('daemonUrl') ?? '').trim();
		const platform = String(formData.get('platform') ?? '').trim() || undefined;
		const version = String(formData.get('version') ?? '').trim() || undefined;

		let preconfigured: PreconfiguredCliSummary | undefined;
		const rawPre = String(formData.get('preconfiguredJson') ?? '').trim();
		if (rawPre) {
			try {
				preconfigured = JSON.parse(rawPre) as PreconfiguredCliSummary;
			} catch {
				preconfigured = undefined;
			}
		}

		const db = await getDb();
		const rawProgramNames = String(formData.get('programNamesJson') ?? '').trim();
		if (rawProgramNames) {
			try {
				const parsed = JSON.parse(rawProgramNames) as unknown;
				if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
					const names: Record<string, string> = {};
					for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
						if (typeof v === 'string') names[k] = v;
					}
					upsertProgramNames(db, names);
				}
			} catch {
				// ignore malformed optional program names map
			}
		}

		const res = completePairStep(db, params.draftId, user.id, {
			daemonId,
			daemonUrl,
			platform,
			version,
			preconfigured
		});
		if (!res.ok) {
			return fail(400, { error: res.error });
		}

		throw redirect(303, `/daemons/onboarding/${params.draftId}/ari`);
	}
};
