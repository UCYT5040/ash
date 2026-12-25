import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import {
	buildFeedbackRetriagePrompt,
	getEffectiveStaticDisposition,
	summarizeFeedbackAndChanges
} from '../src/lib/feedback';
import { sanitizeHtml } from '../src/lib/sanitize';
import {
	createGlobalCheckReport,
	getReviewerEditStats,
	listGlobalCheckReports,
	listReviewerEditLogs,
	markEditLogsAnalyzed,
	recordGroupedReviewEdit,
	updateGlobalCheckReportStatus
} from '../src/lib/server/activity';
import { CoordinatorService } from '../src/lib/server/coordinator';
import { ensureSchema } from '../src/lib/server/db/init';
import * as schema from '../src/lib/server/db/schema';
import {
	clearReviewerStyleProfile,
	loadLearningContext,
	loadProgramReviewGuide,
	loadReviewerStyleProfile,
	resetProgramReviewGuide,
	saveProgramReviewGuide,
	saveReviewerStyleProfile
} from '../src/lib/server/learning';
import {
	getDaemonForSettings,
	unregisterDaemon,
	upsertProgramNames,
	upsertUserDaemonLink
} from '../src/lib/server/onboarding';
import { loadReviewerPreferences, saveReviewerPreferences } from '../src/lib/server/preferences';
import {
	addReviewerComment,
	clearReviewFeedback,
	deleteReviewerComment,
	editReviewerComment,
	listReviewerComments,
	loadReviewFeedback,
	loadReviewLayoutData,
	markHumanReviewSubmitted,
	recordDraftSentToAri,
	reopenHumanReview,
	saveHumanReviewDraft,
	saveReviewFeedback
} from '../src/lib/server/review';
import { loadDashboardHomeStats } from '../src/lib/server/stats';

function makeTestDb() {
	const sqlite = new Database(':memory:');
	ensureSchema(sqlite);
	const db = drizzle(sqlite, { schema });
	const now = new Date('2026-12-25T00:00:00.000Z');
	db.insert(schema.user)
		.values([
			{
				id: 'u-me',
				name: 'Jeremiah',
				email: 'me@example.com',
				emailVerified: true,
				slackId: 'U_ME',
				createdAt: now,
				updatedAt: now
			},
			{
				id: 'u-other',
				name: 'Other Reviewer',
				email: 'other@example.com',
				emailVerified: true,
				slackId: 'U_OTHER',
				createdAt: now,
				updatedAt: now
			}
		])
		.run();
	return { sqlite, db, coordinator: new CoordinatorService(db), now };
}

describe('sanitizeHtml', () => {
	test('strips dangerous tags, event handlers, and unsafe URL schemes while keeping safe markup', () => {
		const dirty = `
			<h1>Hello</h1>
			<script>alert('xss')</script>
			<iframe src="https://evil.example"></iframe>
			<p onclick="evil()">Check <a href="javascript:alert(1)">bad</a> and <a href="https://example.com">good</a></p>
			<img src="x" onerror="alert(2)" />
			<pre><code>const x = 1;</code></pre>
		`;
		const clean = sanitizeHtml(dirty);
		expect(clean).toContain('<h1>Hello</h1>');
		expect(clean).toContain('<pre><code>const x = 1;</code></pre>');
		expect(clean).toContain('href="https://example.com"');
		expect(clean).toContain('rel="noopener noreferrer"');
		expect(clean).not.toContain('<script');
		expect(clean).not.toContain('alert(');
		expect(clean).not.toContain('<iframe');
		expect(clean).not.toContain('onclick=');
		expect(clean).not.toContain('onerror=');
		expect(clean).not.toContain('javascript:');
	});
});

describe('review service', () => {
	test('loadReviewLayoutData auto-claims unclaimed projects without stealing another reviewer claim', () => {
		const { sqlite, db, coordinator, now } = makeTestDb();
		try {
			upsertProgramNames(db, { 'prog-a': 'Program Alpha' }, now);

			const first = loadReviewLayoutData(
				db,
				{
					userId: 'u-me',
					reviewerId: 'U_ME',
					programSlug: 'prog-a',
					projectId: 'proj-1',
					autoClaim: true
				},
				now
			);
			expect(first.programName).toBe('Program Alpha');
			expect(first.snapshot.assignment.reviewerClaim?.reviewerId).toBe('U_ME');
			expect(first.claimOwnerName).toBe('Jeremiah');

			// Another reviewer opening the same project does NOT steal the claim.
			const second = loadReviewLayoutData(
				db,
				{
					userId: 'u-other',
					reviewerId: 'U_OTHER',
					programSlug: 'prog-a',
					projectId: 'proj-1',
					autoClaim: true
				},
				new Date(now.getTime() + 1_000)
			);
			expect(second.snapshot.assignment.reviewerClaim?.reviewerId).toBe('U_ME');
			expect(second.claimOwnerName).toBe('Jeremiah');

			// Re-verify coordinator snapshot exposes human review after saving draft.
			coordinator.saveRecommendation({
				recommendation: {
					recommendationId: 'rec-1',
					projectId: 'proj-1',
					programSlug: 'prog-a',
					commitSha: 'abc123',
					sessionId: 'sess-1',
					createdAt: now.toISOString(),
					decision: 'approved',
					confidence: 0.9,
					summary: 'Solid app',
					draftNote: 'Great work!',
					internalNote: 'Clean repo',
					demoExpectation: 'works',
					flagDispositions: []
				}
			});

			const accepted = saveHumanReviewDraft(
				db,
				{
					programSlug: 'prog-a',
					projectId: 'proj-1',
					reviewerId: 'U_ME',
					decision: 'approved',
					note: 'Great work!',
					audit: 'Clean repo'
				},
				new Date(now.getTime() + 2_000)
			);
			expect(accepted.status).toBe('accepted');

			const overridden = saveHumanReviewDraft(
				db,
				{
					programSlug: 'prog-a',
					projectId: 'proj-1',
					reviewerId: 'U_ME',
					decision: 'changes',
					note: 'Please fix the demo link.',
					audit: 'Broken demo'
				},
				new Date(now.getTime() + 3_000)
			);
			expect(overridden.status).toBe('overridden');

			const snap = coordinator.getProjectSnapshot('prog-a', 'proj-1');
			expect(snap.latestHumanReview?.finalDecision).toBe('changes');
			expect(snap.latestHumanReview?.editedDraft?.note).toBe('Please fix the demo link.');
		} finally {
			sqlite.close();
		}
	});

	test('feedback persistence, ACP default dispositions, summary diffs, and multi-session snapshots', () => {
		const { sqlite, db, coordinator, now } = makeTestDb();
		try {
			// Two sessions (one migrated from another reviewer).
			db.insert(schema.acpSessions)
				.values([
					{
						sessionId: 'sess-old',
						acpSessionId: 'acp-old',
						programSlug: 'prog-a',
						projectId: 'proj-2',
						ownerReviewerId: 'U_OTHER',
						ownerDaemonId: 'd-other',
						handedOffFromSessionId: null,
						status: 'completed',
						lastCommitSha: '1111111',
						createdAt: now.toISOString(),
						updatedAt: now.toISOString()
					},
					{
						sessionId: 'sess-new',
						acpSessionId: 'acp-new',
						programSlug: 'prog-a',
						projectId: 'proj-2',
						ownerReviewerId: 'U_ME',
						ownerDaemonId: 'd-me',
						handedOffFromSessionId: 'sess-old',
						status: 'completed',
						lastCommitSha: '2222222',
						createdAt: new Date(now.getTime() + 5_000).toISOString(),
						updatedAt: new Date(now.getTime() + 5_000).toISOString()
					}
				])
				.run();
			coordinator.appendTranscript({
				sessionId: 'sess-old',
				entries: [
					{ seq: 1, at: now.toISOString(), sessionId: 'sess-old', kind: 'user', content: 'Initial triage' }
				]
			});
			const snap = coordinator.getProjectSnapshot('prog-a', 'proj-2');
			expect(snap.sessions.map((s) => s.sessionId)).toEqual(['sess-new', 'sess-old']);
			expect(snap.sessions[0]?.handedOffFromSessionId).toBe('sess-old');
			expect(snap.sessions[1]?.entries).toHaveLength(1);

			// Save and reload reviewer feedback.
			const saved = saveReviewFeedback(
				db,
				{
					programSlug: 'prog-a',
					projectId: 'proj-2',
					reviewerId: 'U_ME',
					feedback: {
						staticChecks: {
							'readme-links': { disposition: 'uphold', comment: 'Link 404s for me too.' }
						},
						acpChecks: {
							'ai-slop': { disposition: 'dismiss', comment: 'Looks hand-written.' }
						},
						demo: { outcome: 'broken', comment: 'Server crashes on startup.' },
						overallComment: 'Please re-evaluate with the broken demo.'
					}
				},
				now
			);
			const reloaded = loadReviewFeedback(db, {
				programSlug: 'prog-a',
				projectId: 'proj-2',
				reviewerId: 'U_ME'
			});
			expect(reloaded.demo.outcome).toBe('broken');
			expect(reloaded.staticChecks['readme-links']?.comment).toBe('Link 404s for me too.');

			const rec = {
				recommendationId: 'rec-2',
				projectId: 'proj-2',
				programSlug: 'prog-a',
				commitSha: '2222222',
				sessionId: 'sess-new',
				createdAt: now.toISOString(),
				decision: 'approved' as const,
				summary: 'Looks fine',
				draftNote: 'Approved!',
				demoExpectation: 'works' as const,
				flagDispositions: [
					{ checkId: 'readme-links', action: 'dismiss' as const, reason: 'Flaky host' }
				]
			};

			// Effective disposition defaults to ACP when human hasn't overridden, and uses human override when set.
			expect(getEffectiveStaticDisposition('other-flag', saved, rec)).toEqual({
				disposition: 'uphold',
				source: 'default'
			});
			expect(
				getEffectiveStaticDisposition('readme-links', { ...saved, staticChecks: {} }, rec)
			).toEqual({
				disposition: 'dismiss',
				source: 'acp'
			});
			expect(getEffectiveStaticDisposition('readme-links', saved, rec)).toEqual({
				disposition: 'uphold',
				source: 'human'
			});

			const summaryItems = summarizeFeedbackAndChanges({
				basePath: '/review/prog-a/proj-2',
				feedback: saved,
				audit: {
					projectId: 'proj-2',
					programSlug: 'prog-a',
					commitSha: '2222222',
					auditedAt: now.toISOString(),
					auditedBy: 'me',
					sandboxMode: 'container',
					checks: [
						{
							checkId: 'readme-links',
							title: 'README links work',
							status: 'warn',
							severity: 'warning',
							tier: 'static',
							summary: '1 dead link',
							durationMs: 10
						}
					],
					demoRecipe: null,
					artifacts: []
				},
				acpChecks: [{ checkId: 'ai-slop', status: 'warn', summary: 'Generic template' }],
				recommendation: rec,
				humanReview: {
					recommendationId: 'rec-2',
					projectId: 'proj-2',
					programSlug: 'prog-a',
					reviewerId: 'U_ME',
					status: 'overridden',
					updatedAt: now.toISOString(),
					finalDecision: 'changes',
					editedDraft: { note: 'Please fix the crash.' }
				}
			});
			expect(summaryItems.map((i) => i.id)).toContain('static:readme-links');
			expect(summaryItems.map((i) => i.id)).toContain('acp:ai-slop');
			expect(summaryItems.map((i) => i.id)).toContain('demo:feedback');
			expect(summaryItems.map((i) => i.id)).toContain('decision:verdict');
			expect(summaryItems.map((i) => i.id)).toContain('decision:note');

			const prompt = buildFeedbackRetriagePrompt({
				summaryItems,
				overallComment: saved.overallComment
			});
			expect(prompt).toContain('README links work');
			expect(prompt).toContain('ai-slop');
			expect(prompt).toContain('Server crashes on startup.');
			expect(prompt).toContain('Please re-evaluate with the broken demo.');

			clearReviewFeedback(db, { programSlug: 'prog-a', projectId: 'proj-2', reviewerId: 'U_ME' });
			expect(
				loadReviewFeedback(db, { programSlug: 'prog-a', projectId: 'proj-2', reviewerId: 'U_ME' })
					.overallComment
			).toBe('');
		} finally {
			sqlite.close();
		}
	});

	test('reviewer preferences return defaults and persist customized reject messages', () => {
		const { sqlite, db, now } = makeTestDb();
		try {
			const defaults = loadReviewerPreferences(db, 'U_NEW');
			expect(defaults.rejectMessages.rejectionLeadIn).toBe('Hi,');
			expect(defaults.rejectMessages.changesLeadIn).toBe('Hi,');
			expect(defaults.rejectMessages.joinStyle).toBe('bullets');
			expect(defaults.rejectMessages.checkMessages['readme-exists']).toBe('Please add a README!');

			saveReviewerPreferences(
				db,
				'U_NEW',
				{
					rejectMessages: {
						...defaults.rejectMessages,
						rejectionLeadIn: 'Hey!',
						joinStyle: 'spaces',
						checkMessages: {
							...defaults.rejectMessages.checkMessages,
							'readme-exists': 'Add a README before reshipping!'
						}
					}
				},
				now
			);

			const reloaded = loadReviewerPreferences(db, 'U_NEW');
			expect(reloaded.rejectMessages.rejectionLeadIn).toBe('Hey!');
			expect(reloaded.rejectMessages.joinStyle).toBe('spaces');
			expect(reloaded.rejectMessages.checkMessages['readme-exists']).toBe(
				'Add a README before reshipping!'
			);
			expect(reloaded.rejectMessages.checkMessages['source-code']).toBe(
				defaults.rejectMessages.checkMessages['source-code']
			);
		} finally {
			sqlite.close();
		}
	});

	test('reviewer style profiles and program review guides persist with fallback chain', () => {
		const { sqlite, db, now } = makeTestDb();
		try {
			expect(loadReviewerStyleProfile(db, 'U_STYLE')).toBeNull();
			const defaultCtx = loadLearningContext(db, 'U_STYLE', 'phantom');
			expect(defaultCtx.reviewGuide.content).toContain('Program Review & Justification Guide');

			saveProgramReviewGuide(db, '*', '# Global Custom Guide', 'U_STYLE', now);
			expect(loadProgramReviewGuide(db, 'phantom').content).toBe('# Global Custom Guide');

			saveProgramReviewGuide(db, 'phantom', '# Phantom Specific Guide', 'U_STYLE', now);
			expect(loadProgramReviewGuide(db, 'phantom').content).toBe('# Phantom Specific Guide');
			expect(loadProgramReviewGuide(db, 'other').content).toBe('# Global Custom Guide');

			resetProgramReviewGuide(db, 'phantom');
			expect(loadProgramReviewGuide(db, 'phantom').content).toBe('# Global Custom Guide');

			saveReviewerStyleProfile(
				db,
				'U_STYLE',
				{
					overallSummary: 'Friendly and brief.',
					mannerisms: ["Uses 'nice work!'"],
					justificationStyle: 'Short and factual.',
					technicalFeaturesStyle: 'Stack + core feature.',
					makerNoteStyle: 'Warm.',
					rejectMessageStyle: 'Constructive.',
					examples: [],
					updatedAt: now.toISOString()
				},
				now
			);
			const loadedProfile = loadReviewerStyleProfile(db, 'U_STYLE');
			expect(loadedProfile?.overallSummary).toBe('Friendly and brief.');

			clearReviewerStyleProfile(db, 'U_STYLE');
			expect(loadReviewerStyleProfile(db, 'U_STYLE')).toBeNull();
		} finally {
			sqlite.close();
		}
	});

	test('groups repeated review edits, skips no-ops, tracks activity logs, and manages global reports', () => {
		const { sqlite, db, now } = makeTestDb();
		try {
			const base = {
				decision: 'approved' as const,
				note: 'Great app!',
				audit: 'Original AI audit',
				technicalFeatures: 'TS CLI',
				deflateSeconds: null,
				deflationReason: ''
			};

			// No-op edit is ignored.
			expect(
				recordGroupedReviewEdit(
					db,
					{
						programSlug: 'prog-a',
						projectId: 'p1',
						recommendationId: 'rec-1',
						reviewerId: 'U_ME',
						baselineSource: 'acp',
						before: base,
						after: { ...base }
					},
					now
				)
			).toBeNull();

			// First edit creates group with editCount=1.
			const first = recordGroupedReviewEdit(
				db,
				{
					programSlug: 'prog-a',
					projectId: 'p1',
					recommendationId: 'rec-1',
					reviewerId: 'U_ME',
					baselineSource: 'acp',
					before: base,
					after: { ...base, note: 'Nice app!' }
				},
				now
			);
			expect(first?.editCount).toBe(1);
			expect(first?.changedFields).toEqual(['note']);

			// Second edit within 15m groups into the same row preserving original `before`.
			const second = recordGroupedReviewEdit(
				db,
				{
					programSlug: 'prog-a',
					projectId: 'p1',
					recommendationId: 'rec-1',
					reviewerId: 'U_ME',
					baselineSource: 'human',
					before: { ...base, note: 'Nice app!' },
					after: { ...base, note: 'Nice app, tested on Linux!', audit: 'Shorter audit' }
				},
				new Date(now.getTime() + 5 * 60_000)
			);
			expect(second?.editId).toBe(first?.editId);
			expect(second?.editCount).toBe(2);
			expect(second?.before.note).toBe('Great app!');
			expect(second?.changedFields).toEqual(['note', 'audit']);

			// Marking analyzed forces the next edit into a new group.
			expect(
				markEditLogsAnalyzed(db, 'U_ME', [first!.editId], { changeSummary: 'Shortened audits' }, now)
			).toBe(1);

			const third = recordGroupedReviewEdit(
				db,
				{
					programSlug: 'prog-a',
					projectId: 'p1',
					recommendationId: 'rec-1',
					reviewerId: 'U_ME',
					baselineSource: 'human',
					before: { ...base, note: 'Nice app, tested on Linux!', audit: 'Shorter audit' },
					after: { ...base, note: 'Final edit!', audit: 'Shorter audit' }
				},
				new Date(now.getTime() + 6 * 60_000)
			);
			expect(third?.editId).not.toBe(first?.editId);
			expect(third?.editCount).toBe(1);

			const stats = getReviewerEditStats(db, 'U_ME');
			expect(stats.totalGroupedEdits).toBe(2);
			expect(stats.unanalyzedEdits).toBe(1);
			expect(stats.totalIndividualSaves).toBe(3);
			expect(listReviewerEditLogs(db, 'U_ME', { onlyUnanalyzed: true })).toHaveLength(1);

			// Global check reports lifecycle + activity logs.
			const report = createGlobalCheckReport(
				db,
				'U_ME',
				{
					programSlug: 'prog-a',
					projectId: 'p1',
					title: 'Detect itch.io broken downloads',
					category: 'missing_check',
					trigger: 'human_feedback',
					suggestedCheckId: 'demo-host',
					description: 'Reviewer flagged a recurring itch.io link issue that should be caught statically.'
				},
				now
			);
			expect(report.status).toBe('open');
			expect(listGlobalCheckReports(db, { status: 'open' })).toHaveLength(1);

			const resolved = updateGlobalCheckReportStatus(
				db,
				{
					reportId: report.reportId,
					actorReviewerId: 'U_OTHER',
					status: 'resolved',
					resolutionNote: 'Added check rule.'
				},
				new Date(now.getTime() + 60_000)
			);
			expect(resolved?.status).toBe('resolved');
			expect(resolved?.resolutionNote).toBe('Added check rule.');

			const dismissed = updateGlobalCheckReportStatus(
				db,
				{
					reportId: report.reportId,
					actorReviewerId: 'U_OTHER',
					status: 'dismissed'
				},
				new Date(now.getTime() + 120_000)
			);
			expect(dismissed?.status).toBe('dismissed');

			const activityRows = db.select().from(schema.activityLogs).all();
			const actions = activityRows.map((r) => r.action);
			expect(actions).toContain('draft.edited');
			expect(actions).toContain('style.refined_from_edits');
			expect(actions).toContain('global_report.created');
			expect(actions).toContain('global_report.resolved');
			expect(actions).toContain('global_report.dismissed');
		} finally {
			sqlite.close();
		}
	});

	test('reviewer comments support add, list, author-only edit/delete, and activity logs', () => {
		const { sqlite, db, now } = makeTestDb();
		try {
			const first = addReviewerComment(
				db,
				{
					programSlug: 'prog-a',
					projectId: 'proj-9',
					authorReviewerId: 'U_ME',
					body: 'Maker is a beginner, be gentle with the deflation.'
				},
				now
			);
			const second = addReviewerComment(
				db,
				{
					programSlug: 'prog-a',
					projectId: 'proj-9',
					authorReviewerId: 'U_OTHER',
					body: 'Agreed, demo ran fine on Linux.'
				},
				new Date(now.getTime() + 10_000)
			);

			const listed = listReviewerComments(db, 'prog-a', 'proj-9');
			expect(listed.map((c) => c.commentId)).toEqual([first.commentId, second.commentId]);
			expect(listed[0]?.authorName).toBeTruthy();

			// Non-author cannot edit or delete.
			expect(
				editReviewerComment(db, {
					commentId: first.commentId,
					actorReviewerId: 'U_OTHER',
					body: 'Hijacked'
				})
			).toBeNull();
			expect(
				deleteReviewerComment(db, {
					commentId: first.commentId,
					actorReviewerId: 'U_OTHER'
				})
			).toBe(false);

			// Author can edit and delete.
			const edited = editReviewerComment(
				db,
				{
					commentId: first.commentId,
					actorReviewerId: 'U_ME',
					body: 'Updated note: verified with maker on Slack.'
				},
				new Date(now.getTime() + 20_000)
			);
			expect(edited?.body).toBe('Updated note: verified with maker on Slack.');
			expect(
				deleteReviewerComment(
					db,
					{ commentId: second.commentId, actorReviewerId: 'U_OTHER' },
					new Date(now.getTime() + 30_000)
				)
			).toBe(true);
			expect(listReviewerComments(db, 'prog-a', 'proj-9')).toHaveLength(1);

			const actions = db
				.select()
				.from(schema.activityLogs)
				.all()
				.map((r) => r.action);
			expect(actions).toContain('comment.created');
			expect(actions).toContain('comment.edited');
			expect(actions).toContain('comment.deleted');
		} finally {
			sqlite.close();
		}
	});

	test('logs draft.saved (even accepted), projectTitle, draft.sent_to_ari, stats, cache clear, and daemon unregister', () => {
		const { sqlite, db, now } = makeTestDb();
		try {
			const coordinator = new CoordinatorService(db);
			coordinator.saveRecommendation({
				recommendation: {
					recommendationId: 'rec-log-1',
					projectId: 'proj-log',
					programSlug: 'prog-a',
					commitSha: 'aaaaaaa',
					sessionId: 'sess-log-1',
					createdAt: now.toISOString(),
					decision: 'approved',
					summary: 'Great build',
					draftNote: 'Awesome work!',
					internalNote: 'Verified locally.',
					technicalFeatures: 'SvelteKit + SQLite.',
					demoExpectation: 'works',
					flagDispositions: []
				},
				session: {
					sessionId: 'sess-log-1',
					acpSessionId: null,
					programSlug: 'prog-a',
					projectId: 'proj-log',
					ownerReviewerId: 'U_ME',
					ownerDaemonId: 'd-me',
					status: 'completed',
					createdAt: now.toISOString(),
					updatedAt: now.toISOString()
				}
			});

			// Unedited acceptance still emits draft.saved.
			saveHumanReviewDraft(
				db,
				{
					programSlug: 'prog-a',
					projectId: 'proj-log',
					projectTitle: 'Pixel Quest',
					reviewerId: 'U_ME',
					decision: 'approved',
					note: 'Awesome work!',
					audit: 'Verified locally.',
					technicalFeatures: 'SvelteKit + SQLite.',
					recommendationId: 'rec-log-1'
				},
				now
			);
			saveHumanReviewDraft(
				db,
				{
					programSlug: 'prog-a',
					projectId: 'proj-log',
					projectTitle: 'Pixel Quest',
					reviewerId: 'U_ME',
					decision: 'approved',
					note: 'Awesome work! Really polished.',
					audit: 'Verified locally.',
					technicalFeatures: 'SvelteKit + SQLite.',
					recommendationId: 'rec-log-1'
				},
				new Date(now.getTime() + 5_000)
			);
			recordDraftSentToAri(
				db,
				{
					programSlug: 'prog-a',
					projectId: 'proj-log',
					projectTitle: 'Pixel Quest',
					reviewerId: 'U_ME',
					decision: 'approved',
					recommendationId: 'rec-log-1',
					ariUrl: 'https://ari.hackclub.com/p/prog-a/review/proj-log'
				},
				new Date(now.getTime() + 10_000)
			);

			const edits = listReviewerEditLogs(db, 'U_ME');
			expect(edits[0]?.projectTitle).toBe('Pixel Quest');

			const actActions = db
				.select()
				.from(schema.activityLogs)
				.all()
				.map((r) => r.action);
			expect(actActions).toContain('draft.saved');
			expect(actActions).toContain('draft.edited');
			expect(actActions).toContain('draft.sent_to_ari');

			db.insert(schema.daemons)
				.values({
					daemonId: 'd-me',
					reviewerId: 'U_ME',
					version: '0.1.0',
					platform: 'linux',
					sandboxMode: 'podman',
					programsJson: '["prog-a"]',
					registeredAt: now.toISOString(),
					lastSeenAt: now.toISOString()
				})
				.run();
			upsertUserDaemonLink(db, {
				userId: 'u1',
				daemonId: 'd-me',
				daemonUrl: 'http://127.0.0.1:4290',
				daemonToken: 'ash_dm_test'
			});

			const stats = loadDashboardHomeStats(db, { userId: 'u1', reviewerId: 'U_ME' }, now);
			expect(stats.triaged.totalProjects).toBe(1);
			expect(stats.triaged.approved).toBe(1);
			expect(stats.myReviews.total).toBe(1);
			expect(stats.myReviews.sentToAriByMe).toBe(1);
			expect(stats.daemons.online).toBe(1);
			expect(stats.recentActivity.length).toBeGreaterThanOrEqual(3);

			// Clear project cache preserves humanReviews & activityLogs.
			const cleared = coordinator.clearProjectCache('prog-a', 'proj-log');
			expect(cleared.sessions).toBe(1);
			expect(cleared.recommendations).toBe(1);
			expect(db.select().from(schema.humanReviews).all()).toHaveLength(1);
			expect(db.select().from(schema.activityLogs).all().length).toBeGreaterThanOrEqual(3);

			// Daemon settings lookup & unregister enforce ownership.
			expect(getDaemonForSettings(db, 'd-me', 'u1', 'U_OTHER')).toBeNull();
			expect(getDaemonForSettings(db, 'd-me', 'u1', 'U_ME')?.link?.daemonUrl).toBe(
				'http://127.0.0.1:4290'
			);
			expect(unregisterDaemon(db, 'd-me', 'u1', 'U_OTHER').ok).toBe(false);
			expect(unregisterDaemon(db, 'd-me', 'u1', 'U_ME', now).ok).toBe(true);
			expect(getDaemonForSettings(db, 'd-me', 'u1', 'U_ME')).toBeNull();
		} finally {
			sqlite.close();
		}
	});

	test('markHumanReviewSubmitted releases claim, preserves draft, is idempotent, and reopenHumanReview restores edited', () => {
		const { sqlite, db, now } = makeTestDb();
		try {
			const coordinator = new CoordinatorService(db);
			coordinator.saveRecommendation({
				recommendation: {
					recommendationId: 'rec-sub-1',
					projectId: 'proj-sub',
					programSlug: 'prog-a',
					commitSha: 'bbbbbbb',
					sessionId: 'sess-sub-1',
					createdAt: now.toISOString(),
					decision: 'changes',
					summary: 'Needs screenshot update',
					draftNote: 'Please update screenshot.',
					internalNote: 'bad screenshot',
					technicalFeatures: '',
					demoExpectation: 'works',
					flagDispositions: []
				},
				session: {
					sessionId: 'sess-sub-1',
					acpSessionId: null,
					programSlug: 'prog-a',
					projectId: 'proj-sub',
					ownerReviewerId: 'U_ME',
					ownerDaemonId: 'd-me',
					status: 'completed',
					createdAt: now.toISOString(),
					updatedAt: now.toISOString()
				}
			});
			saveHumanReviewDraft(
				db,
				{
					programSlug: 'prog-a',
					projectId: 'proj-sub',
					projectTitle: 'Shot Test',
					reviewerId: 'U_ME',
					decision: 'changes',
					note: 'Edited note for maker.',
					audit: 'bad screenshot',
					recommendationId: 'rec-sub-1'
				},
				now
			);
			coordinator.claimProject(
				{ programSlug: 'prog-a', projectId: 'proj-sub', reviewerId: 'U_ME' },
				now
			);

			// Manual mark-submitted preserves editedDraft and releases own claim.
			const marked = markHumanReviewSubmitted(
				db,
				{
					programSlug: 'prog-a',
					projectId: 'proj-sub',
					reviewerId: 'U_ME',
					source: 'manual',
					projectTitle: 'Shot Test'
				},
				new Date(now.getTime() + 1_000)
			);
			expect(marked.alreadySubmitted).toBe(false);
			expect(marked.review.status).toBe('sent');
			expect(marked.review.editedDraft?.note).toBe('Edited note for maker.');
			expect(coordinator.getAssignment('prog-a', 'proj-sub').reviewerClaim).toBeNull();

			// Repeat call is idempotent (no duplicate activity log).
			const repeat = markHumanReviewSubmitted(
				db,
				{
					programSlug: 'prog-a',
					projectId: 'proj-sub',
					reviewerId: 'U_ME',
					source: 'auto_reconcile'
				},
				new Date(now.getTime() + 2_000)
			);
			expect(repeat.alreadySubmitted).toBe(true);
			const markedLogs = db
				.select()
				.from(schema.activityLogs)
				.all()
				.filter((r) => r.action === 'review.marked_submitted');
			expect(markedLogs).toHaveLength(1);

			// Reopen restores status to 'edited' and logs review.reopened.
			const reopened = reopenHumanReview(
				db,
				{ programSlug: 'prog-a', projectId: 'proj-sub', reviewerId: 'U_ME' },
				new Date(now.getTime() + 3_000)
			);
			expect(reopened?.status).toBe('edited');
			expect(reopened?.editedDraft?.note).toBe('Edited note for maker.');

			// Auto-reconcile force-releases a claim held by another reviewer.
			coordinator.claimProject(
				{ programSlug: 'prog-a', projectId: 'proj-sub', reviewerId: 'U_OTHER' },
				new Date(now.getTime() + 4_000)
			);
			const autoRes = markHumanReviewSubmitted(
				db,
				{
					programSlug: 'prog-a',
					projectId: 'proj-sub',
					reviewerId: 'U_ME',
					decision: 'rejected',
					source: 'auto_reconcile',
					decidedAt: new Date(now.getTime() + 5_000).toISOString()
				},
				new Date(now.getTime() + 5_000)
			);
			expect(autoRes.review.status).toBe('sent');
			expect(autoRes.review.finalDecision).toBe('rejected');
			expect(coordinator.getAssignment('prog-a', 'proj-sub').reviewerClaim).toBeNull();

			const actions = db
				.select()
				.from(schema.activityLogs)
				.all()
				.map((r) => r.action);
			expect(actions).toContain('review.marked_submitted');
			expect(actions).toContain('review.reopened');
		} finally {
			sqlite.close();
		}
	});
});
