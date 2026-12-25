import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import { upsertProgramNames, upsertUserDaemonLink } from '#lib/server/onboarding';
import { loadQueueServerData } from '#lib/server/queue';

export const load: PageServerLoad = async ({ locals, request }) => {
	const { user, reviewerId } = await requireAuthenticatedReviewer(locals, request);
	const db = await getDb();
	return loadQueueServerData(db, user.id, reviewerId);
};

export const actions: Actions = {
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
		if (!res.ok) {
			return fail(400, { error: res.error });
		}
		return { ok: true };
	},
	syncProgramNames: async ({ locals, request }) => {
		await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const raw = String(formData.get('programNamesJson') ?? '').trim();
		if (!raw) return { ok: true };

		try {
			const parsed = JSON.parse(raw) as unknown;
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				const names: Record<string, string> = {};
				for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
					if (typeof v === 'string') names[k] = v;
				}
				const db = await getDb();
				upsertProgramNames(db, names);
			}
		} catch {
			return fail(400, { error: 'Invalid program names payload.' });
		}
		return { ok: true };
	}
};
