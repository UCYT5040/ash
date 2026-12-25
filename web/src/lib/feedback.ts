import type { AuditBundle, HumanReview, Recommendation } from '@ash/shared';
import { z } from 'zod';
import { formatHours } from './queue';

export const checkDispositionSchema = z.enum(['uphold', 'dismiss']);
export type CheckDisposition = z.infer<typeof checkDispositionSchema>;

export const CheckFeedbackEntrySchema = z.object({
	disposition: checkDispositionSchema.nullable().optional(),
	comment: z.string().optional()
});
export type CheckFeedbackEntry = z.infer<typeof CheckFeedbackEntrySchema>;

export const demoOutcomeSchema = z.enum(['works', 'mostly_works', 'broken']);
export type DemoOutcome = z.infer<typeof demoOutcomeSchema>;

export const DemoFeedbackSchema = z.object({
	outcome: demoOutcomeSchema.nullable().optional(),
	comment: z.string().optional()
});
export type DemoFeedback = z.infer<typeof DemoFeedbackSchema>;

export const ReviewFeedbackStateSchema = z.object({
	staticChecks: z.record(CheckFeedbackEntrySchema).default({}),
	acpChecks: z.record(CheckFeedbackEntrySchema).default({}),
	demo: DemoFeedbackSchema.default({}),
	overallComment: z.string().default(''),
	updatedAt: z.string().optional()
});
export type ReviewFeedbackState = z.infer<typeof ReviewFeedbackStateSchema>;

export function createEmptyFeedbackState(): ReviewFeedbackState {
	return {
		staticChecks: {},
		acpChecks: {},
		demo: {},
		overallComment: ''
	};
}

export function getEffectiveStaticDisposition(
	checkId: string,
	feedback: ReviewFeedbackState,
	recommendation: Recommendation | null
): { disposition: CheckDisposition; source: 'human' | 'acp' | 'default' } {
	const human = feedback.staticChecks[checkId]?.disposition;
	if (human === 'dismiss' || human === 'uphold') {
		return { disposition: human, source: 'human' };
	}
	const acp = recommendation?.flagDispositions.find((d) => d.checkId === checkId)?.action;
	if (acp === 'dismiss' || acp === 'uphold') {
		return { disposition: acp, source: 'acp' };
	}
	return { disposition: 'uphold', source: 'default' };
}

export function getEffectiveAcpDisposition(
	checkId: string,
	feedback: ReviewFeedbackState
): { disposition: CheckDisposition; source: 'human' | 'default' } {
	const human = feedback.acpChecks[checkId]?.disposition;
	if (human === 'dismiss' || human === 'uphold') {
		return { disposition: human, source: 'human' };
	}
	return { disposition: 'uphold', source: 'default' };
}

export interface FeedbackSummaryItem {
	id: string;
	category: 'static-check' | 'acp-check' | 'demo' | 'decision';
	label: string;
	badge?: string;
	detail: string;
	targetHref: string;
}

export interface AcpCheckLike {
	checkId: string;
	status: string;
	summary: string;
}

function trimSnippet(text: string, max = 160): string {
	const clean = text.trim().replace(/\s+/g, ' ');
	if (clean.length <= max) return clean;
	return `${clean.slice(0, max - 1)}…`;
}

export function summarizeFeedbackAndChanges(input: {
	basePath: string;
	feedback: ReviewFeedbackState;
	audit: AuditBundle | null;
	acpChecks: readonly AcpCheckLike[];
	recommendation: Recommendation | null;
	humanReview: HumanReview | null;
}): FeedbackSummaryItem[] {
	const items: FeedbackSummaryItem[] = [];
	const checkTitleMap = new Map((input.audit?.checks ?? []).map((c) => [c.checkId, c.title]));
	const acpRecDispMap = new Map(
		(input.recommendation?.flagDispositions ?? []).map((d) => [d.checkId, d.action])
	);

	// Static check feedback & human disposition overrides.
	for (const [checkId, entry] of Object.entries(input.feedback.staticChecks)) {
		const title = checkTitleMap.get(checkId) ?? checkId;
		const comment = entry.comment?.trim() ?? '';
		const acpDefault = acpRecDispMap.get(checkId) ?? 'uphold';
		const dispositionChanged = Boolean(entry.disposition && entry.disposition !== acpDefault);

		if (!comment && !dispositionChanged && !entry.disposition) continue;
		if (!comment && !dispositionChanged) continue;

		const parts: string[] = [];
		if (dispositionChanged && entry.disposition) {
			parts.push(`Set to ${entry.disposition} (was ${acpDefault})`);
		}
		if (comment) parts.push(trimSnippet(comment));

		items.push({
			id: `static:${checkId}`,
			category: 'static-check',
			label: title,
			badge: entry.disposition === 'dismiss' ? 'Dismissed' : entry.disposition === 'uphold' ? 'Upheld' : 'Comment',
			detail: parts.join(' — '),
			targetHref: `${input.basePath}/checks`
		});
	}

	// ACP check feedback & dismissals.
	const acpCheckMap = new Map(input.acpChecks.map((c) => [c.checkId, c]));
	for (const [checkId, entry] of Object.entries(input.feedback.acpChecks)) {
		const comment = entry.comment?.trim() ?? '';
		const dismissed = entry.disposition === 'dismiss';
		if (!comment && !dismissed) continue;

		const acpItem = acpCheckMap.get(checkId);
		const parts: string[] = [];
		if (dismissed) parts.push('Dismissed by reviewer');
		if (comment) parts.push(trimSnippet(comment));

		items.push({
			id: `acp:${checkId}`,
			category: 'acp-check',
			label: checkId,
			badge: dismissed ? 'Dismissed' : acpItem?.status ? `Comment (${acpItem.status})` : 'Comment',
			detail: parts.join(' — '),
			targetHref: `${input.basePath}/checks`
		});
	}

	// Demo outcome & comment.
	const demoOutcome = input.feedback.demo.outcome ?? null;
	const demoComment = input.feedback.demo.comment?.trim() ?? '';
	if (demoOutcome || demoComment) {
		const parts: string[] = [];
		if (demoOutcome) parts.push(`Outcome: ${demoOutcome.replace('_', ' ')}`);
		if (demoComment) parts.push(trimSnippet(demoComment));
		items.push({
			id: 'demo:feedback',
			category: 'demo',
			label: 'Demo',
			badge: demoOutcome ? demoOutcome.replace('_', ' ') : 'Comment',
			detail: parts.join(' — '),
			targetHref: `${input.basePath}/demo`
		});
	}

	// Decision box diffs against ACP's recommendation.
	const rec = input.recommendation;
	const hr = input.humanReview;
	if (rec && hr) {
		if (hr.finalDecision && hr.finalDecision !== rec.decision) {
			items.push({
				id: 'decision:verdict',
				category: 'decision',
				label: 'Decision changed',
				badge: hr.finalDecision,
				detail: `Changed from ${rec.decision} to ${hr.finalDecision}`,
				targetHref: `${input.basePath}/decision`
			});
		}
		if (hr.editedDraft) {
			if (hr.editedDraft.note !== rec.draftNote) {
				items.push({
					id: 'decision:note',
					category: 'decision',
					label: 'Note to maker edited',
					detail: hr.editedDraft.note.trim()
						? trimSnippet(hr.editedDraft.note)
						: 'Cleared note to maker',
					targetHref: `${input.basePath}/decision`
				});
			}
			if ((hr.editedDraft.audit ?? '') !== (rec.internalNote ?? '')) {
				items.push({
					id: 'decision:audit',
					category: 'decision',
					label: 'Internal audit edited',
					detail: hr.editedDraft.audit?.trim()
						? trimSnippet(hr.editedDraft.audit)
						: 'Cleared internal audit note',
					targetHref: `${input.basePath}/decision`
				});
			}
			if ((hr.editedDraft.technicalFeatures ?? '') !== (rec.technicalFeatures ?? '')) {
				items.push({
					id: 'decision:features',
					category: 'decision',
					label: 'Technical features edited',
					detail: hr.editedDraft.technicalFeatures?.trim()
						? trimSnippet(hr.editedDraft.technicalFeatures)
						: 'Cleared technical features',
					targetHref: `${input.basePath}/decision`
				});
			}
			if ((hr.editedDraft.deflateSeconds ?? null) !== (rec.deflateSeconds ?? null)) {
				items.push({
					id: 'decision:deflate',
					category: 'decision',
					label: 'Deflation adjusted',
					detail: `Changed from ${formatHours(rec.deflateSeconds ?? null)} to ${formatHours(hr.editedDraft.deflateSeconds ?? null)}`,
					targetHref: `${input.basePath}/decision`
				});
			}
		}
	}

	return items;
}

export function buildFeedbackRetriagePrompt(input: {
	summaryItems: readonly FeedbackSummaryItem[];
	overallComment: string;
}): string {
	const lines: string[] = [];
	if (input.summaryItems.length > 0) {
		lines.push('Reviewer feedback and modifications:');
		for (const item of input.summaryItems) {
			const tag = item.badge ? `[${item.category} · ${item.badge}]` : `[${item.category}]`;
			lines.push(`- ${tag} ${item.label}: ${item.detail}`);
		}
	}
	const overall = input.overallComment.trim();
	if (overall) {
		if (lines.length > 0) lines.push('');
		lines.push('Overall reviewer comment:');
		lines.push(overall);
	}
	return lines.join('\n');
}
