import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import type { SseEvent } from '@ash/shared';
import {
	issueReviewerToken,
	requireReviewerAuth,
	revokeReviewerToken,
	verifyReviewerToken
} from '../src/lib/server/auth';
import { CoordinatorError, CoordinatorService } from '../src/lib/server/coordinator';
import { ensureSchema } from '../src/lib/server/db/init';
import * as schema from '../src/lib/server/db/schema';
import { EventHub } from '../src/lib/server/events';

function makeTestCoordinator() {
	const sqlite = new Database(':memory:');
	ensureSchema(sqlite);
	const db = drizzle(sqlite, { schema });
	const events = new EventHub();
	const service = new CoordinatorService(db, {
		leaseTtlMs: 120_000,
		heartbeatIntervalMs: 30_000,
		events
	});
	return { sqlite, db, events, service };
}

describe('web coordinator auth (per-reviewer tokens)', () => {
	test('issues hashed token, verifies valid Bearer header, and rejects revoked/invalid tokens', () => {
		const { sqlite, db } = makeTestCoordinator();
		try {
			const issued = issueReviewerToken(db, 'rev_alice', 'laptop');
			expect(issued.token.startsWith('ash_rv_')).toBe(true);

			// Plaintext token must never be stored in SQLite.
			const row = db.select().from(schema.reviewerTokens).get();
			expect(row?.tokenHash).not.toBe(issued.token);
			expect(row?.reviewerId).toBe('rev_alice');

			const verified = verifyReviewerToken(db, issued.token);
			expect(verified?.reviewerId).toBe('rev_alice');

			const okReq = new Request('http://localhost/api/v1/assignments', {
				headers: { authorization: `Bearer ${issued.token}` }
			});
			expect(requireReviewerAuth(okReq, db).ok).toBe(true);

			const badReq = new Request('http://localhost/api/v1/assignments', {
				headers: { authorization: 'Bearer wrong-token' }
			});
			const badRes = requireReviewerAuth(badReq, db);
			expect(badRes.ok).toBe(false);
			if (!badRes.ok) expect(badRes.response.status).toBe(401);

			expect(revokeReviewerToken(db, issued.tokenId)).toBe(true);
			expect(verifyReviewerToken(db, issued.token)).toBeNull();
		} finally {
			sqlite.close();
		}
	});
});

describe('web CoordinatorService', () => {
	test('prevents duplicate daemon leases, expires stale leases, enforces owner on heartbeat/release, and supports transfer', () => {
		const { sqlite, service, events } = makeTestCoordinator();
		const emitted: SseEvent[] = [];
		const unsub = events.subscribe({ programSlug: 'prog_1' }, (e) => emitted.push(e));
		const otherProgramEvents: SseEvent[] = [];
		const unsubOther = events.subscribe({ programSlug: 'prog_2' }, (e) =>
			otherProgramEvents.push(e)
		);

		try {
			const t0 = new Date('2026-12-24T22:00:00.000Z');
			const t1 = new Date(t0.getTime() + 60_000);
			const t2 = new Date(t0.getTime() + 180_000);

			const first = service.acquireLease(
				{ daemonId: 'd1', reviewerId: 'alice', programSlug: 'prog_1', projectId: 'sub_1' },
				t0
			);
			expect(first.acquired).toBe(true);

			// Second daemon is blocked while lease is active.
			const conflict = service.acquireLease(
				{ daemonId: 'd2', reviewerId: 'bob', programSlug: 'prog_1', projectId: 'sub_1' },
				t1
			);
			expect(conflict.acquired).toBe(false);

			// Heartbeat and release reject non-owner.
			expect(() =>
				service.heartbeatLease('prog_1', 'sub_1', { daemonId: 'd2', status: 'running' }, t1)
			).toThrow(CoordinatorError);
			expect(() =>
				service.releaseLease('prog_1', 'sub_1', { daemonId: 'd2' }, t1)
			).toThrow(CoordinatorError);

			// Transfer without force fails for non-owner; force succeeds and records provenance.
			const deniedTransfer = service.transferLease(
				'prog_1',
				'sub_1',
				{ targetDaemonId: 'd2', targetReviewerId: 'bob' },
				'bob',
				t1
			);
			expect(deniedTransfer.transferred).toBe(false);

			const forced = service.transferLease(
				'prog_1',
				'sub_1',
				{
					targetDaemonId: 'd2',
					targetReviewerId: 'bob',
					force: true,
					reason: 'shift change'
				},
				'bob',
				t1
			);
			expect(forced.transferred).toBe(true);
			expect(forced.lease.transferredFromDaemonId).toBe('d1');
			expect(forced.lease.transferredFromReviewerId).toBe('alice');

			// After expiry (t2 is 3m later, TTL is 2m), d1 can acquire again.
			const reacquired = service.acquireLease(
				{ daemonId: 'd1', reviewerId: 'alice', programSlug: 'prog_1', projectId: 'sub_1' },
				new Date(t2.getTime() + 60_000)
			);
			expect(reacquired.acquired).toBe(true);

			// Reviewer claims stay strictly decoupled from daemon leases.
			const claim = service.claimProject(
				{ reviewerId: 'carol', programSlug: 'prog_1', projectId: 'sub_1', ariSynced: false },
				t1
			);
			expect(claim.claimed).toBe(true);
			const assignment = service.getAssignment('prog_1', 'sub_1', new Date(t2.getTime() + 60_000));
			expect(assignment.daemonLease?.daemonId).toBe('d1');
			expect(assignment.reviewerClaim?.reviewerId).toBe('carol');

			expect(emitted.some((e) => e.event === 'lease.updated')).toBe(true);
			expect(emitted.some((e) => e.event === 'claim.updated')).toBe(true);
			expect(otherProgramEvents).toHaveLength(0);
		} finally {
			unsub();
			unsubOther();
			sqlite.close();
		}
	});

	test('keeps recommendations immutable and transcripts idempotent', () => {
		const { sqlite, service } = makeTestCoordinator();
		try {
			const now = '2026-12-24T22:00:00.000Z';
			service.saveRecommendation({
				session: {
					sessionId: 'sess_1',
					acpSessionId: 'acp_1',
					programSlug: 'prog_1',
					projectId: 'sub_1',
					ownerReviewerId: 'alice',
					ownerDaemonId: 'd1',
					status: 'completed',
					lastCommitSha: 'abc123',
					createdAt: now,
					updatedAt: now
				},
				recommendation: {
					recommendationId: 'rec_1',
					projectId: 'sub_1',
					programSlug: 'prog_1',
					commitSha: 'abc123',
					sessionId: 'sess_1',
					createdAt: now,
					decision: 'approved',
					summary: 'Looks good',
					draftNote: 'Nice work!',
					demoExpectation: 'works',
					flagDispositions: []
				}
			});

			expect(() =>
				service.saveRecommendation({
					recommendation: {
						recommendationId: 'rec_1',
						projectId: 'sub_1',
						programSlug: 'prog_1',
						commitSha: 'abc123',
						sessionId: 'sess_1',
						createdAt: now,
						decision: 'rejected',
						summary: 'Overwrite attempt',
						draftNote: 'No',
						demoExpectation: 'broken',
						flagDispositions: []
					}
				})
			).toThrow(CoordinatorError);

			const entries = [
				{ seq: 0, at: now, sessionId: 'sess_1', kind: 'user' as const, content: 'Start' },
				{ seq: 1, at: now, sessionId: 'sess_1', kind: 'assistant' as const, content: 'Done' }
			];
			expect(service.appendTranscript({ sessionId: 'sess_1', entries })).toBe(2);
			expect(service.appendTranscript({ sessionId: 'sess_1', entries })).toBe(0);
			expect(service.getTranscript('sess_1').map((e) => e.seq)).toEqual([0, 1]);
		} finally {
			sqlite.close();
		}
	});
});
