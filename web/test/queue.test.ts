import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import {
	filterAndSortQueueItems,
	isAriProjectDecided,
	isReviewSentForLatest,
	mergeQueueItems,
	resolveDefaultViewTab,
	type LiveAriProgramBatch
} from '../src/lib/queue';
import { CoordinatorService } from '../src/lib/server/coordinator';
import { ensureSchema } from '../src/lib/server/db/init';
import * as schema from '../src/lib/server/db/schema';
import {
	completePairStep,
	createOnboardingDraft,
	listUserDaemonLinks,
	submitOnboardingDraft,
	updateDraftStep,
	upsertProgramNames
} from '../src/lib/server/onboarding';
import { loadQueueServerData, type CoordinatorQueueItem } from '../src/lib/server/queue';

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
				name: 'Other',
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

function makeCoordItem(overrides: Partial<CoordinatorQueueItem> = {}): CoordinatorQueueItem {
	return {
		programSlug: 'prog-a',
		projectId: 'p1',
		title: null,
		author: null,
		evidenceSeconds: null,
		lease: null,
		claim: null,
		audit: null,
		recommendation: null,
		humanReview: null,
		isMyTriage: false,
		...overrides
	};
}

function makeBatch(rows: LiveAriProgramBatch['rows'], programSlug = 'prog-a'): LiveAriProgramBatch {
	return { programSlug, ariBaseUrl: 'https://ari.hackclub.com', rows };
}

describe('queue merge, fallback, filter, and sort', () => {
	test('resolveDefaultViewTab prefers my-holds -> my-triage -> all', () => {
		const baseRow = {
			id: 'p1',
			title: 'App',
			author: 'Alice',
			authorSlackId: 'U1',
			evidenceSeconds: 3600,
			status: 'pending' as const,
			track: 'software' as const,
			ago: '2h ago',
			evidence: 'commits' as const,
			color: '#fff',
			thumb: null,
			priority: false,
			isUpdate: false,
			claim: null
		};

		const allOnly = mergeQueueItems({
			liveBatches: [makeBatch([baseRow])],
			coordinatorItems: [],
			jobs: [],
			programNames: { 'prog-a': 'Program A' }
		});
		expect(resolveDefaultViewTab(allOnly)).toBe('all');

		const withMyTriage = mergeQueueItems({
			liveBatches: [makeBatch([baseRow])],
			coordinatorItems: [makeCoordItem({ isMyTriage: true })],
			jobs: [],
			programNames: { 'prog-a': 'Program A' }
		});
		expect(resolveDefaultViewTab(withMyTriage)).toBe('my-triage');

		const withMyHold = mergeQueueItems({
			liveBatches: [makeBatch([{ ...baseRow, claim: { mine: true, byName: 'Jeremiah' } }])],
			coordinatorItems: [makeCoordItem({ isMyTriage: true })],
			jobs: [],
			programNames: { 'prog-a': 'Program A' }
		});
		expect(resolveDefaultViewTab(withMyHold)).toBe('my-holds');
	});

	test('mergeQueueItems keeps coordinator-only my-triage items and excludes sent reviews', () => {
		const items = mergeQueueItems({
			liveBatches: [],
			coordinatorItems: [
				makeCoordItem({
					projectId: 'p-ready',
					title: 'Ready App',
					isMyTriage: true,
					recommendation: {
						recommendationId: 'r1',
						decision: 'approved',
						confidence: 0.9,
						summary: 'Looks great',
						demoExpectation: 'works',
						createdAt: '2026-12-25T00:00:00.000Z',
						ownerReviewerId: 'U_ME',
						ownerName: 'Jeremiah',
						isMine: true
					}
				}),
				makeCoordItem({
					projectId: 'p-sent',
					title: 'Already Sent',
					isMyTriage: false,
					recommendation: {
						recommendationId: 'r2',
						decision: 'approved',
						confidence: 0.9,
						summary: 'Sent',
						demoExpectation: 'works',
						createdAt: '2026-12-25T00:00:00.000Z',
						ownerReviewerId: 'U_ME',
						ownerName: 'Jeremiah',
						isMine: true
					},
					humanReview: {
						status: 'sent',
						finalDecision: 'approved',
						updatedAt: '2026-12-25T00:00:00.000Z'
					}
				})
			],
			jobs: [],
			programNames: { 'prog-a': 'Program Alpha' }
		});

		expect(items.map((i) => i.projectId)).toEqual(['p-ready']);
		expect(items[0]?.programName).toBe('Program Alpha');
		expect(items[0]?.triageState).toBe('ready');
	});

	test('filterAndSortQueueItems supports triage-ready default sort, hours, search, facets, and hideOthersHolds', () => {
		const rows: LiveAriProgramBatch['rows'] = [
			{
				id: 'p-untriaged',
				title: 'Oldest Untriaged',
				author: 'Bob',
				authorSlackId: 'U_BOB',
				evidenceSeconds: 18_000,
				status: 'pending',
				track: 'hardware',
				ago: '5d ago',
				evidence: 'commits',
				color: '#000',
				thumb: null,
				priority: false,
				isUpdate: false,
				claim: { mine: false, byName: 'Other' }
			},
			{
				id: 'p-triaging',
				title: 'Active Triage',
				author: 'Carol',
				authorSlackId: 'U_CAROL',
				evidenceSeconds: 3_600,
				status: 'pending',
				track: 'software',
				ago: '2d ago',
				evidence: 'commits',
				color: '#000',
				thumb: null,
				priority: true,
				isUpdate: true,
				claim: null
			},
			{
				id: 'p-ready',
				title: 'Ready App',
				author: 'Alice',
				authorSlackId: 'U_ALICE',
				evidenceSeconds: 7_200,
				status: 'pending',
				track: 'software',
				ago: '1d ago',
				evidence: 'commits',
				color: '#000',
				thumb: null,
				priority: false,
				isUpdate: false,
				claim: null
			}
		];

		const merged = mergeQueueItems({
			liveBatches: [makeBatch(rows)],
			coordinatorItems: [
				makeCoordItem({
					projectId: 'p-ready',
					recommendation: {
						recommendationId: 'r1',
						decision: 'approved',
						confidence: 0.9,
						summary: 'Ship it',
						demoExpectation: 'works',
						createdAt: '2026-12-25T00:00:00.000Z',
						ownerReviewerId: 'U_ME',
						ownerName: 'Jeremiah',
						isMine: true
					},
					isMyTriage: true
				})
			],
			jobs: [
				{
					id: 'j1',
					kind: 'triage',
					source: 'manual',
					programSlug: 'prog-a',
					projectId: 'p-triaging',
					status: 'running',
					startedAt: '2026-12-25T00:00:00.000Z',
					finishedAt: null,
					error: null,
					summary: null
				}
			],
			programNames: { 'prog-a': 'Summer of Making' }
		});

		const readyFirst = filterAndSortQueueItems(merged, {
			view: 'all',
			search: '',
			program: 'all',
			facet: 'all',
			hideOthersHolds: false,
			sort: 'triage-ready'
		});
		expect(readyFirst.map((i) => i.projectId)).toEqual(['p-ready', 'p-triaging', 'p-untriaged']);

		const byHours = filterAndSortQueueItems(merged, {
			view: 'all',
			search: '',
			program: 'all',
			facet: 'all',
			hideOthersHolds: false,
			sort: 'hours'
		});
		expect(byHours.map((i) => i.projectId)).toEqual(['p-untriaged', 'p-ready', 'p-triaging']);

		const hideOthers = filterAndSortQueueItems(merged, {
			view: 'all',
			search: '',
			program: 'all',
			facet: 'all',
			hideOthersHolds: true,
			sort: 'oldest'
		});
		expect(hideOthers.map((i) => i.projectId)).toEqual(['p-triaging', 'p-ready']);

		const bySearch = filterAndSortQueueItems(merged, {
			view: 'all',
			search: 'u_alice',
			program: 'all',
			facet: 'all',
			hideOthersHolds: false,
			sort: 'oldest'
		});
		expect(bySearch.map((i) => i.projectId)).toEqual(['p-ready']);

		const byDecision = filterAndSortQueueItems(merged, {
			view: 'all',
			search: '',
			program: 'all',
			facet: 'approved',
			hideOthersHolds: false,
			sort: 'oldest'
		});
		expect(byDecision.map((i) => i.projectId)).toEqual(['p-ready']);
	});
});

describe('user daemon links and coordinator queue loader', () => {
	test('submitOnboardingDraft persists user_daemon_links and loadQueueServerData resolves names and isMyTriage', () => {
		const { sqlite, db, coordinator, now } = makeTestDb();
		try {
			const draft = createOnboardingDraft(
				db,
				{
					userId: 'u-me',
					reviewerId: 'U_ME',
					webOrigin: 'http://localhost:5173',
					coordinatorUrl: 'http://localhost:5173'
				},
				now
			);
			const savedToken = draft.daemonToken!;

			coordinator.registerDaemon(
				{
					daemonId: 'daemon-me',
					reviewerId: 'U_ME',
					version: '0.1.0',
					platform: 'linux',
					sandboxMode: 'container',
					programs: ['prog-a']
				},
				now
			);
			completePairStep(
				db,
				draft.draftId,
				'u-me',
				{ daemonId: 'daemon-me', daemonUrl: 'http://127.0.0.1:4290' },
				now
			);
			updateDraftStep(
				db,
				draft.draftId,
				'u-me',
				(s) => ({
					...s,
					ari: { ...s.ari, completed: true, cookieConfigured: true, enrolledPrograms: ['prog-a'] },
					acp: { completed: true, provider: 'opencode', model: 'm1' }
				}),
				now
			);
			const sub = submitOnboardingDraft(db, draft.draftId, 'u-me', now);
			expect(sub.ok).toBe(true);

			const links = listUserDaemonLinks(db, 'u-me');
			expect(links).toHaveLength(1);
			expect(links[0]?.daemonId).toBe('daemon-me');
			expect(links[0]?.daemonToken).toBe(savedToken);

			upsertProgramNames(db, { 'prog-a': 'Program Alpha' }, now);
			coordinator.acquireLease(
				{
					daemonId: 'daemon-me',
					reviewerId: 'U_ME',
					programSlug: 'prog-a',
					projectId: 'proj-42'
				},
				now
			);

			const qData = loadQueueServerData(db, 'u-me', 'U_ME', new Date(now.getTime() + 1_000));
			expect(qData.hasRegisteredDaemons).toBe(true);
			expect(qData.programNames['prog-a']).toBe('Program Alpha');
			expect(qData.coordinatorItems).toHaveLength(1);
			expect(qData.coordinatorItems[0]?.projectId).toBe('proj-42');
			expect(qData.coordinatorItems[0]?.isMyTriage).toBe(true);
			expect(qData.coordinatorItems[0]?.lease?.reviewerName).toBe('Jeremiah');
		} finally {
			sqlite.close();
		}
	});

	test('isReviewSentForLatest, isAriProjectDecided, and reshipment visibility', () => {
		expect(
			isReviewSentForLatest(
				{ status: 'sent', updatedAt: '2026-12-25T10:00:00.000Z' },
				{ createdAt: '2026-12-25T09:00:00.000Z' }
			)
		).toBe(true);
		expect(
			isReviewSentForLatest(
				{ status: 'sent', updatedAt: '2026-12-25T09:00:00.000Z' },
				{ createdAt: '2026-12-25T10:00:00.000Z' }
			)
		).toBe(false);
		expect(
			isReviewSentForLatest(
				{ status: 'edited', updatedAt: '2026-12-25T10:00:00.000Z' },
				{ createdAt: '2026-12-25T09:00:00.000Z' }
			)
		).toBe(false);

		expect(
			isAriProjectDecided({
				state: { decided: false, closed: false } as any,
				ship: { status: 'pending' } as any
			})
		).toBe(false);
		expect(
			isAriProjectDecided({
				state: { decided: true, closed: false } as any,
				ship: { status: 'pending' } as any
			})
		).toBe(true);
		expect(
			isAriProjectDecided({
				state: { decided: false, closed: false } as any,
				ship: { status: 'changes' } as any
			})
		).toBe(true);

		const reshipped = mergeQueueItems({
			liveBatches: [],
			coordinatorItems: [
				makeCoordItem({
					projectId: 'p-reship',
					title: 'Reshipped App',
					isMyTriage: true,
					recommendation: {
						recommendationId: 'r-new',
						decision: 'approved',
						confidence: 0.9,
						summary: 'New pass after changes',
						demoExpectation: 'works',
						createdAt: '2026-12-25T12:00:00.000Z',
						ownerReviewerId: 'U_ME',
						ownerName: 'Jeremiah',
						isMine: true
					},
					humanReview: {
						status: 'sent',
						finalDecision: 'changes',
						updatedAt: '2026-12-25T10:00:00.000Z'
					}
				}),
				makeCoordItem({
					projectId: 'p-done',
					title: 'Completed App',
					isMyTriage: true,
					recommendation: {
						recommendationId: 'r-old',
						decision: 'approved',
						confidence: 0.9,
						summary: 'Approved',
						demoExpectation: 'works',
						createdAt: '2026-12-25T09:00:00.000Z',
						ownerReviewerId: 'U_ME',
						ownerName: 'Jeremiah',
						isMine: true
					},
					humanReview: {
						status: 'sent',
						finalDecision: 'approved',
						updatedAt: '2026-12-25T10:00:00.000Z'
					}
				})
			],
			jobs: [],
			programNames: { 'prog-a': 'Program Alpha' }
		});
		expect(reshipped.map((i) => i.projectId)).toEqual(['p-reship']);
		expect(reshipped[0]?.triageState).toBe('ready');
	});
});
