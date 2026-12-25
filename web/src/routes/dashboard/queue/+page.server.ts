import type { RecommendationDecision } from '@ash/shared';
import { fail } from '@sveltejs/kit';
import type { Actions, PageServerLoad } from './$types';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import { upsertProgramNames, upsertUserDaemonLink } from '#lib/server/onboarding';
import { loadQueueServerData } from '#lib/server/queue';
import { markHumanReviewSubmitted } from '#lib/server/review';

const VALID_DECISIONS = new Set<string>(['approved', 'changes', 'rejected']);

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
	},
	reconcileSubmitted: async ({ locals, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();
		const raw = String(formData.get('itemsJson') ?? '').trim();
		if (!raw) return { ok: true, reconciledCount: 0 };

		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {
			return fail(400, { error: 'Invalid reconcile payload.' });
		}
		if (!Array.isArray(parsed)) {
			return fail(400, { error: 'Reconcile payload must be an array.' });
		}

		const db = await getDb();
		let reconciledCount = 0;
		for (const entry of parsed.slice(0, 50)) {
			if (!entry || typeof entry !== 'object') continue;
			const item = entry as Record<string, unknown>;
			const programSlug = typeof item.programSlug === 'string' ? item.programSlug.trim() : '';
			const projectId = typeof item.projectId === 'string' ? item.projectId.trim() : '';
			if (!programSlug || !projectId) continue;
			const rawDecision = typeof item.decision === 'string' ? item.decision.trim() : '';
			const decision = VALID_DECISIONS.has(rawDecision)
				? (rawDecision as RecommendationDecision)
				: undefined;
			const source: 'manual' | 'auto_reconcile' =
				item.source === 'manual' ? 'manual' : 'auto_reconcile';
			const projectTitle =
				typeof item.projectTitle === 'string' && item.projectTitle.trim()
					? item.projectTitle.trim()
					: null;
			const decidedAt =
				typeof item.decidedAt === 'string' && item.decidedAt.trim() ? item.decidedAt.trim() : null;

			const res = markHumanReviewSubmitted(db, {
				programSlug,
				projectId,
				reviewerId,
				decision,
				source,
				projectTitle,
				decidedAt
			});
			if (!res.alreadySubmitted) reconciledCount += 1;
		}

		return { ok: true, reconciledCount };
	}
};
