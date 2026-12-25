import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { DaemonPairingPayloadSchema } from '@ash/shared';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { eq } from 'drizzle-orm';
import { CoordinatorService } from '../src/lib/server/coordinator';
import { ensureSchema } from '../src/lib/server/db/init';
import * as schema from '../src/lib/server/db/schema';
import {
	cancelOnboardingDraft,
	canSubmitDraft,
	completePairStep,
	createOnboardingDraft,
	getOwnedDraft,
	listDaemonsForDirectory,
	listInProgressDraftsForUser,
	submitOnboardingDraft,
	updateDraftStep,
	upsertProgramNames
} from '../src/lib/server/onboarding';

function makeTestDb() {
	const sqlite = new Database(':memory:');
	ensureSchema(sqlite);
	const db = drizzle(sqlite, { schema });
	const now = new Date('2026-12-25T00:00:00.000Z');
	db.insert(schema.user)
		.values([
			{
				id: 'user-me',
				name: 'Me Reviewer',
				email: 'me@example.com',
				emailVerified: true,
				slackId: 'U_ME',
				createdAt: now,
				updatedAt: now
			},
			{
				id: 'user-other',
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

describe('daemon onboarding service', () => {
	test('createOnboardingDraft issues a hashed reviewer token and valid base64url pairing payload', () => {
		const { sqlite, db, now } = makeTestDb();
		try {
			const draft = createOnboardingDraft(
				db,
				{
					userId: 'user-me',
					reviewerId: 'U_ME',
					webOrigin: 'http://localhost:5173',
					coordinatorUrl: 'http://localhost:5173'
				},
				now
			);

			expect(draft.status).toBe('in_progress');
			expect(draft.daemonToken?.startsWith('ash_dm_')).toBe(true);
			expect(draft.pairingPayload).toBeTruthy();
			expect(draft.canSubmit).toBe(false);

			const decoded = JSON.parse(Buffer.from(draft.pairingPayload!, 'base64url').toString('utf8'));
			const parsed = DaemonPairingPayloadSchema.parse(decoded);
			expect(parsed.daemonToken).toBe(draft.daemonToken!);
			expect(parsed.coordinatorUrl).toBe('http://localhost:5173');
			expect(parsed.reviewerId).toBe('U_ME');
			expect(parsed.coordinatorToken?.startsWith('ash_rv_')).toBe(true);

			const tokenRow = db
				.select()
				.from(schema.reviewerTokens)
				.where(eq(schema.reviewerTokens.tokenId, draft.reviewerTokenId))
				.get();
			expect(tokenRow).toBeDefined();
			expect(tokenRow?.revokedAt).toBeNull();
			expect(tokenRow?.tokenHash).not.toBe(parsed.coordinatorToken);

			// Ownership check prevents another user from accessing the draft.
			expect(getOwnedDraft(db, draft.draftId, 'user-other')).toBeNull();
		} finally {
			sqlite.close();
		}
	});

	test('completePairStep validates registration, clears pairingPayload, and auto-checks preconfigured CLI settings', () => {
		const { sqlite, db, coordinator, now } = makeTestDb();
		try {
			const draft = createOnboardingDraft(
				db,
				{
					userId: 'user-me',
					reviewerId: 'U_ME',
					webOrigin: 'http://localhost:5173',
					coordinatorUrl: 'http://localhost:5173'
				},
				now
			);

			// Rejects before coordinator registration.
			const early = completePairStep(
				db,
				draft.draftId,
				'user-me',
				{
					daemonId: 'daemon-me-1',
					daemonUrl: 'http://127.0.0.1:4290'
				},
				now
			);
			expect(early.ok).toBe(false);

			// Rejects non-loopback URL.
			coordinator.registerDaemon(
				{
					daemonId: 'daemon-me-1',
					reviewerId: 'U_ME',
					version: '0.1.0',
					platform: 'linux',
					sandboxMode: 'container',
					programs: ['demo']
				},
				now
			);
			const badUrl = completePairStep(
				db,
				draft.draftId,
				'user-me',
				{
					daemonId: 'daemon-me-1',
					daemonUrl: 'https://evil.example.org'
				},
				now
			);
			expect(badUrl.ok).toBe(false);

			const ok = completePairStep(
				db,
				draft.draftId,
				'user-me',
				{
					daemonId: 'daemon-me-1',
					daemonUrl: 'http://127.0.0.1:4195',
					platform: 'linux',
					version: '0.1.0',
					preconfigured: {
						ariCookieConfigured: true,
						enrolledPrograms: ['demo'],
						backgroundTriageConcurrency: 1,
						acpProvider: 'opencode',
						acpModel: 'test-model',
						decisionsProvider: 'gemini',
						runnerConfigured: true,
						runnerBackend: 'podman'
					}
				},
				now
			);
			expect(ok.ok).toBe(true);
			if (!ok.ok) return;

			expect(ok.draft.pairingPayload).toBeNull();
			expect(ok.draft.daemonUrl).toBe('http://127.0.0.1:4195');
			expect(ok.draft.steps.pair.completed).toBe(true);
			expect(ok.draft.steps.ari.completed).toBe(true);
			expect(ok.draft.steps.acp.completed).toBe(true);
			expect(ok.draft.steps.decisions.completed).toBe(true);
			expect(ok.draft.steps.runner.completed).toBe(true);
			expect(ok.draft.canSubmit).toBe(true);

			// Draft daemon stays hidden from directory until submitted.
			const dirBeforeSubmit = listDaemonsForDirectory(db, 'U_OTHER', now);
			expect(dirBeforeSubmit.find((d) => d.daemonId === 'daemon-me-1')).toBeUndefined();
		} finally {
			sqlite.close();
		}
	});

	test('canSubmitDraft gates on pair, ari, and acp; submit clears secrets and sorts your daemons first', () => {
		const { sqlite, db, coordinator, now } = makeTestDb();
		try {
			// Register another reviewer's finalized daemon (more recently seen).
			coordinator.registerDaemon(
				{
					daemonId: 'daemon-other-1',
					reviewerId: 'U_OTHER',
					version: '0.1.0',
					platform: 'darwin',
					sandboxMode: 'host',
					programs: ['prog-a']
				},
				new Date(now.getTime() + 10_000)
			);

			const draft = createOnboardingDraft(
				db,
				{
					userId: 'user-me',
					reviewerId: 'U_ME',
					webOrigin: 'http://localhost:5173',
					coordinatorUrl: 'http://localhost:5173'
				},
				now
			);
			coordinator.registerDaemon(
				{
					daemonId: 'daemon-me-2',
					reviewerId: 'U_ME',
					version: '0.1.0',
					platform: 'linux',
					sandboxMode: 'container',
					programs: ['prog-b']
				},
				now
			);

			completePairStep(
				db,
				draft.draftId,
				'user-me',
				{ daemonId: 'daemon-me-2', daemonUrl: 'http://127.0.0.1:4290' },
				now
			);
			expect(submitOnboardingDraft(db, draft.draftId, 'user-me', now).ok).toBe(false);

			updateDraftStep(
				db,
				draft.draftId,
				'user-me',
				(s) => ({
					...s,
					ari: { ...s.ari, completed: true, cookieConfigured: true, enrolledPrograms: ['prog-b'] }
				}),
				now
			);
			const afterAri = getOwnedDraft(db, draft.draftId, 'user-me')!;
			expect(canSubmitDraft(afterAri.steps)).toBe(false);

			updateDraftStep(
				db,
				draft.draftId,
				'user-me',
				(s) => ({
					...s,
					acp: { completed: true, provider: 'opencode', model: 'm1' }
				}),
				now
			);
			const afterAcp = getOwnedDraft(db, draft.draftId, 'user-me')!;
			expect(canSubmitDraft(afterAcp.steps)).toBe(true);

			// Submit succeeds even though optional decisions/runner steps were skipped.
			const submitted = submitOnboardingDraft(db, draft.draftId, 'user-me', now);
			expect(submitted.ok).toBe(true);
			if (!submitted.ok) return;
			expect(submitted.draft.status).toBe('submitted');
			expect(submitted.draft.daemonToken).toBeNull();
			expect(submitted.draft.pairingPayload).toBeNull();
			expect(listInProgressDraftsForUser(db, 'user-me')).toHaveLength(0);

			// Directory lists my daemon FIRST even though the other daemon has a newer heartbeat.
			const dir = listDaemonsForDirectory(db, 'U_ME', new Date(now.getTime() + 20_000));
			expect(dir.map((d) => d.daemonId)).toEqual(['daemon-me-2', 'daemon-other-1']);
			expect(dir[0]?.isMine).toBe(true);
			expect(dir[0]?.ownerName).toBe('Me Reviewer');
			expect(dir[0]?.online).toBe(true);
			expect(dir[1]?.isMine).toBe(false);
		} finally {
			sqlite.close();
		}
	});

	test('cancelOnboardingDraft revokes the issued token, removes unfinalized daemon, and clears secrets', () => {
		const { sqlite, db, coordinator, now } = makeTestDb();
		try {
			const draft = createOnboardingDraft(
				db,
				{
					userId: 'user-me',
					reviewerId: 'U_ME',
					webOrigin: 'http://localhost:5173',
					coordinatorUrl: 'http://localhost:5173'
				},
				now
			);
			coordinator.registerDaemon(
				{
					daemonId: 'daemon-temp',
					reviewerId: 'U_ME',
					version: '0.1.0',
					platform: 'linux',
					sandboxMode: 'container',
					programs: []
				},
				now
			);
			completePairStep(
				db,
				draft.draftId,
				'user-me',
				{ daemonId: 'daemon-temp', daemonUrl: 'http://127.0.0.1:4290' },
				now
			);

			const canceled = cancelOnboardingDraft(db, draft.draftId, 'user-me', now);
			expect(canceled.ok).toBe(true);
			if (!canceled.ok) return;
			expect(canceled.draft.status).toBe('canceled');
			expect(canceled.draft.daemonToken).toBeNull();
			expect(canceled.draft.pairingPayload).toBeNull();

			const tokenRow = db
				.select()
				.from(schema.reviewerTokens)
				.where(eq(schema.reviewerTokens.tokenId, draft.reviewerTokenId))
				.get();
			expect(tokenRow?.revokedAt).toBeTruthy();

			const daemonRow = db
				.select()
				.from(schema.daemons)
				.where(eq(schema.daemons.daemonId, 'daemon-temp'))
				.get();
			expect(daemonRow).toBeUndefined();
		} finally {
			sqlite.close();
		}
	});

	test('upsertProgramNames resolves human-readable program names with ID fallback', () => {
		const { sqlite, db, coordinator, now } = makeTestDb();
		try {
			upsertProgramNames(db, { 'prog-1': 'Hack Club Arcade' }, now);
			coordinator.registerDaemon(
				{
					daemonId: 'daemon-names',
					reviewerId: 'U_ME',
					version: '0.1.0',
					platform: 'linux',
					sandboxMode: 'container',
					programs: ['prog-1', 'prog-unknown']
				},
				now
			);

			const dir = listDaemonsForDirectory(db, 'U_ME', now);
			expect(dir[0]?.programEntries).toEqual([
				{ id: 'prog-1', name: 'Hack Club Arcade' },
				{ id: 'prog-unknown', name: 'prog-unknown' }
			]);
		} finally {
			sqlite.close();
		}
	});
});
