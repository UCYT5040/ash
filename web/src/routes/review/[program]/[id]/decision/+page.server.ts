import type { RecommendationDecision } from '@ash/shared';
import { fail } from '@sveltejs/kit';
import type { Actions } from './$types';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import { recordDraftSentToAri, saveHumanReviewDraft } from '#lib/server/review';

const VALID_DECISIONS = new Set<string>(['approved', 'changes', 'rejected']);

export const actions: Actions = {
	saveDraft: async ({ locals, params, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();

		const rawDecision = String(formData.get('decision') ?? '').trim();
		if (!VALID_DECISIONS.has(rawDecision)) {
			return fail(400, { error: 'Invalid decision value.' });
		}
		const decision = rawDecision as RecommendationDecision;
		const note = String(formData.get('note') ?? '');
		const audit = String(formData.get('audit') ?? '');
		const technicalFeatures = String(formData.get('technicalFeatures') ?? '');
		const deflationReason = String(formData.get('deflationReason') ?? '');
		const recommendationId = String(formData.get('recommendationId') ?? '').trim() || undefined;
		const projectTitle = String(formData.get('projectTitle') ?? '').trim() || null;

		let deflateSeconds: number | null = null;
		const rawDeflate = String(formData.get('deflateSeconds') ?? '').trim();
		if (rawDeflate !== '') {
			const parsed = Number.parseInt(rawDeflate, 10);
			if (!Number.isFinite(parsed) || parsed < 0) {
				return fail(400, { error: 'Invalid deflation amount.' });
			}
			deflateSeconds = parsed;
		}

		let checks: boolean[] | undefined;
		const rawChecks = String(formData.get('checksJson') ?? '').trim();
		if (rawChecks) {
			try {
				const parsed = JSON.parse(rawChecks) as unknown;
				if (Array.isArray(parsed)) {
					checks = parsed.map((v) => Boolean(v));
				}
			} catch {
				checks = undefined;
			}
		}

		const db = await getDb();
		const review = saveHumanReviewDraft(db, {
			programSlug: params.program,
			projectId: params.id,
			projectTitle,
			reviewerId,
			decision,
			note,
			audit,
			technicalFeatures,
			deflateSeconds,
			deflationReason,
			checks,
			recommendationId
		});

		return { ok: true, review };
	},
	recordSentToAri: async ({ locals, params, request }) => {
		const { reviewerId } = await requireAuthenticatedReviewer(locals, request);
		const formData = await request.formData();

		const rawDecision = String(formData.get('decision') ?? '').trim();
		const decision = (VALID_DECISIONS.has(rawDecision)
			? rawDecision
			: 'approved') as RecommendationDecision;
		const recommendationId = String(formData.get('recommendationId') ?? '').trim() || undefined;
		const projectTitle = String(formData.get('projectTitle') ?? '').trim() || null;
		const ariUrl = String(formData.get('ariUrl') ?? '').trim() || undefined;

		let deflateSeconds: number | null = null;
		const rawDeflate = String(formData.get('deflateSeconds') ?? '').trim();
		if (rawDeflate !== '') {
			const parsed = Number.parseInt(rawDeflate, 10);
			if (Number.isFinite(parsed) && parsed >= 0) {
				deflateSeconds = parsed;
			}
		}

		const db = await getDb();
		recordDraftSentToAri(db, {
			programSlug: params.program,
			projectId: params.id,
			reviewerId,
			decision,
			recommendationId,
			deflateSeconds,
			ariUrl,
			projectTitle
		});

		return { ok: true };
	}
};
