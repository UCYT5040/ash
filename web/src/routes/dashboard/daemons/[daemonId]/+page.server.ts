import { error, fail, redirect } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { logActivity } from '#lib/server/activity';
import { CoordinatorService } from '#lib/server/coordinator';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import {
	getDaemonForSettings,
	unregisterDaemon,
	upsertProgramNames,
	upsertUserDaemonLink
} from '#lib/server/onboarding';

export const load: PageServerLoad = async ({ locals, params, request }) => {
	const { user, reviewerId } = await requireAuthenticatedReviewer(locals, request);
	const db = await getDb();
	const settings = getDaemonForSettings(db, params.daemonId, user.id, reviewerId);
	if (!settings) {
		throw error(404, 'Daemon not found or not owned by you.');
	}
	return settings;
};

export const actions: Actions = {
	connectLink: async ({ locals, params, request }) => {
		const { user, reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const daemonUrl = String(formData.get('daemonUrl') ?? '').trim();
		const daemonToken = String(formData.get('daemonToken') ?? '').trim();
		const db = await getDb();

		const settings = getDaemonForSettings(db, params.daemonId, user.id, reviewerId);
		if (!settings) return fail(404, { error: 'Daemon not found.' });

		const res = upsertUserDaemonLink(db, {
			userId: user.id,
			daemonId: params.daemonId,
			daemonUrl,
			daemonToken
		});
		if (!res.ok) return fail(400, { error: res.error });
		logActivity(db, {
			reviewerId,
			action: 'daemon.settings_updated',
			targetType: 'daemon',
			targetId: params.daemonId,
			details: { section: 'link', daemonUrl: res.link.daemonUrl }
		});
		return { ok: true, link: res.link };
	},
	saveProgramNames: async ({ locals, params, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const rawNames = String(formData.get('programNamesJson') ?? '').trim();
		const db = await getDb();
		if (rawNames) {
			try {
				const parsed = JSON.parse(rawNames) as Record<string, string>;
				if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
					upsertProgramNames(db, parsed);
				}
			} catch {
				// Ignore malformed optional programNamesJson.
			}
		}
		logActivity(db, {
			reviewerId,
			action: 'daemon.settings_updated',
			targetType: 'daemon',
			targetId: params.daemonId,
			details: { section: 'ari' }
		});
		return { ok: true };
	},
	noop: async ({ locals, params, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData().catch(() => null);
		const section = String(formData?.get('section') ?? 'settings').trim() || 'settings';
		const db = await getDb();
		logActivity(db, {
			reviewerId,
			action: 'daemon.settings_updated',
			targetType: 'daemon',
			targetId: params.daemonId,
			details: { section }
		});
		return { ok: true };
	},
	clearAllCache: async ({ locals, params, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const db = await getDb();
		const coordinator = new CoordinatorService(db);
		const deleted = coordinator.clearAllCache();
		logActivity(db, {
			reviewerId,
			action: 'cache.cleared',
			targetType: 'project_cache',
			targetId: 'all',
			details: { daemonId: params.daemonId, ...deleted }
		});
		return { ok: true, deleted };
	},
	unregister: async ({ locals, params, request }) => {
		const { user, reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const db = await getDb();
		const res = unregisterDaemon(db, params.daemonId, user.id, reviewerId);
		if (!res.ok) return fail(400, { error: res.error });
		throw redirect(303, '/dashboard/daemons?unregistered=1');
	}
};
