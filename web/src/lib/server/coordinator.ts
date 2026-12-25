import { and, asc, desc, eq } from 'drizzle-orm';
import {
	AcpSessionSchema,
	AuditBundleSchema,
	DaemonLeaseSchema,
	HumanReviewSchema,
	RecommendationSchema,
	ReviewerClaimSchema,
	TranscriptEntrySchema,
	type AcpSession,
	type AuditBundle,
	type AuditUploadRequest,
	type DaemonLease,
	type DaemonLeaseStatus,
	type DaemonRegisterRequest,
	type DaemonRegisterResponse,
	type HumanReview,
	type LeaseAcquireRequest,
	type LeaseAcquireResponse,
	type LeaseHeartbeatRequest,
	type LeaseReleaseRequest,
	type LeaseTransferRequest,
	type LeaseTransferResponse,
	type ProjectAssignment,
	type Recommendation,
	type RecommendationUploadRequest,
	type ReviewerClaim,
	type ReviewerClaimRequest,
	type ReviewerClaimResponse,
	type TranscriptAppendRequest,
	type TranscriptEntry
} from '@ash/shared';
import type { CoordinatorDb } from './db';
import {
	acpSessions,
	acpTranscripts,
	audits,
	daemonLeases,
	daemons,
	humanReviews,
	recommendations,
	reviewerClaims
} from './db/schema';
import type { EventHub } from './events';

export const DEFAULT_LEASE_TTL_MS = 120_000;
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 30_000;

export class CoordinatorError extends Error {
	readonly status: number;

	constructor(status: number, message: string) {
		super(message);
		this.name = 'CoordinatorError';
		this.status = status;
	}
}

export interface CoordinatorOptions {
	leaseTtlMs?: number;
	heartbeatIntervalMs?: number;
	events?: EventHub;
}

const TERMINAL_LEASE_STATUSES = new Set<DaemonLeaseStatus>(['released', 'expired', 'completed']);

function rowToLease(row: typeof daemonLeases.$inferSelect): DaemonLease {
	return DaemonLeaseSchema.parse({
		programSlug: row.programSlug,
		projectId: row.projectId,
		daemonId: row.daemonId,
		reviewerId: row.reviewerId,
		status: row.status,
		acquiredAt: row.acquiredAt,
		heartbeatAt: row.heartbeatAt,
		expiresAt: row.expiresAt,
		transferredFromDaemonId: row.transferredFromDaemonId,
		transferredFromReviewerId: row.transferredFromReviewerId,
		...(row.reason ? { reason: row.reason } : {})
	});
}

function rowToClaim(row: typeof reviewerClaims.$inferSelect): ReviewerClaim {
	return ReviewerClaimSchema.parse({
		programSlug: row.programSlug,
		projectId: row.projectId,
		reviewerId: row.reviewerId,
		claimedAt: row.claimedAt,
		...(row.expiresAt ? { expiresAt: row.expiresAt } : {}),
		ariSynced: row.ariSynced,
		...(row.note ? { note: row.note } : {})
	});
}

function rowToSession(row: typeof acpSessions.$inferSelect): AcpSession {
	return AcpSessionSchema.parse({
		sessionId: row.sessionId,
		acpSessionId: row.acpSessionId,
		programSlug: row.programSlug,
		projectId: row.projectId,
		ownerReviewerId: row.ownerReviewerId,
		ownerDaemonId: row.ownerDaemonId,
		handedOffFromSessionId: row.handedOffFromSessionId,
		status: row.status,
		lastCommitSha: row.lastCommitSha,
		createdAt: row.createdAt,
		updatedAt: row.updatedAt
	});
}

function isLeaseExpired(lease: DaemonLease, nowMs: number): boolean {
	if (TERMINAL_LEASE_STATUSES.has(lease.status)) return true;
	const expMs = Date.parse(lease.expiresAt);
	return Number.isFinite(expMs) && expMs <= nowMs;
}

export class CoordinatorService {
	readonly db: CoordinatorDb;
	readonly leaseTtlMs: number;
	readonly heartbeatIntervalMs: number;
	private readonly events?: EventHub;

	constructor(db: CoordinatorDb, options: CoordinatorOptions = {}) {
		this.db = db;
		this.leaseTtlMs = options.leaseTtlMs ?? DEFAULT_LEASE_TTL_MS;
		this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
		this.events = options.events;
	}

	registerDaemon(input: DaemonRegisterRequest, now: Date = new Date()): DaemonRegisterResponse {
		const nowIso = now.toISOString();
		this.db
			.insert(daemons)
			.values({
				daemonId: input.daemonId,
				reviewerId: input.reviewerId,
				version: input.version,
				platform: input.platform,
				sandboxMode: input.sandboxMode,
				programsJson: JSON.stringify(input.programs),
				registeredAt: nowIso,
				lastSeenAt: nowIso
			})
			.onConflictDoUpdate({
				target: daemons.daemonId,
				set: {
					reviewerId: input.reviewerId,
					version: input.version,
					platform: input.platform,
					sandboxMode: input.sandboxMode,
					programsJson: JSON.stringify(input.programs),
					lastSeenAt: nowIso
				}
			})
			.run();

		return {
			ok: true,
			daemonId: input.daemonId,
			serverTime: nowIso,
			heartbeatIntervalMs: this.heartbeatIntervalMs,
			leaseTtlMs: this.leaseTtlMs
		};
	}

	acquireLease(input: LeaseAcquireRequest, now: Date = new Date()): LeaseAcquireResponse {
		const ttlMs = input.ttlMs ?? this.leaseTtlMs;
		const nowIso = now.toISOString();
		const expiresIso = new Date(now.getTime() + ttlMs).toISOString();

		const outcome = this.db.transaction((): LeaseAcquireResponse => {
			const existingRow = this.db
				.select()
				.from(daemonLeases)
				.where(
					and(
						eq(daemonLeases.programSlug, input.programSlug),
						eq(daemonLeases.projectId, input.projectId)
					)
				)
				.get();

			if (existingRow) {
				const existing = rowToLease(existingRow);
				const expired = isLeaseExpired(existing, now.getTime());
				const sameDaemon = existing.daemonId === input.daemonId;

				if (!expired && !sameDaemon) {
					return {
						acquired: false,
						lease: existing,
						reason: `Project is currently leased by daemon "${existing.daemonId}" (${existing.reviewerId}) until ${existing.expiresAt}.`
					};
				}

				const updated: DaemonLease = DaemonLeaseSchema.parse({
					programSlug: input.programSlug,
					projectId: input.projectId,
					daemonId: input.daemonId,
					reviewerId: input.reviewerId,
					status: 'running',
					acquiredAt: sameDaemon && !expired ? existing.acquiredAt : nowIso,
					heartbeatAt: nowIso,
					expiresAt: expiresIso,
					transferredFromDaemonId:
						!sameDaemon && !expired ? existing.daemonId : existing.transferredFromDaemonId,
					transferredFromReviewerId:
						!sameDaemon && !expired ? existing.reviewerId : existing.transferredFromReviewerId
				});

				this.db
					.update(daemonLeases)
					.set({
						daemonId: updated.daemonId,
						reviewerId: updated.reviewerId,
						status: updated.status,
						acquiredAt: updated.acquiredAt,
						heartbeatAt: updated.heartbeatAt,
						expiresAt: updated.expiresAt,
						transferredFromDaemonId: updated.transferredFromDaemonId ?? null,
						transferredFromReviewerId: updated.transferredFromReviewerId ?? null,
						reason: null
					})
					.where(
						and(
							eq(daemonLeases.programSlug, input.programSlug),
							eq(daemonLeases.projectId, input.projectId)
						)
					)
					.run();

				return { acquired: true, lease: updated };
			}

			const created: DaemonLease = DaemonLeaseSchema.parse({
				programSlug: input.programSlug,
				projectId: input.projectId,
				daemonId: input.daemonId,
				reviewerId: input.reviewerId,
				status: 'running',
				acquiredAt: nowIso,
				heartbeatAt: nowIso,
				expiresAt: expiresIso,
				transferredFromDaemonId: null,
				transferredFromReviewerId: null
			});

			this.db
				.insert(daemonLeases)
				.values({
					programSlug: created.programSlug,
					projectId: created.projectId,
					daemonId: created.daemonId,
					reviewerId: created.reviewerId,
					status: created.status,
					acquiredAt: created.acquiredAt,
					heartbeatAt: created.heartbeatAt,
					expiresAt: created.expiresAt,
					transferredFromDaemonId: null,
					transferredFromReviewerId: null,
					reason: null
				})
				.run();

			return { acquired: true, lease: created };
		});

		if (outcome.acquired) {
			this.events?.publish({ event: 'lease.updated', data: outcome.lease });
		}
		return outcome;
	}

	heartbeatLease(
		programSlug: string,
		projectId: string,
		input: LeaseHeartbeatRequest,
		now: Date = new Date()
	): DaemonLease {
		const ttlMs = input.ttlMs ?? this.leaseTtlMs;
		const nowIso = now.toISOString();
		const expiresIso = new Date(now.getTime() + ttlMs).toISOString();

		const lease = this.db.transaction(() => {
			const row = this.db
				.select()
				.from(daemonLeases)
				.where(
					and(eq(daemonLeases.programSlug, programSlug), eq(daemonLeases.projectId, projectId))
				)
				.get();

			if (!row) {
				throw new CoordinatorError(404, `No lease found for ${programSlug}/${projectId}.`);
			}
			const existing = rowToLease(row);
			if (existing.daemonId !== input.daemonId) {
				throw new CoordinatorError(
					409,
					`Lease is held by daemon "${existing.daemonId}", not "${input.daemonId}".`
				);
			}
			if (isLeaseExpired(existing, now.getTime())) {
				throw new CoordinatorError(409, `Lease for ${programSlug}/${projectId} is no longer active.`);
			}

			const updated: DaemonLease = DaemonLeaseSchema.parse({
				...existing,
				status: input.status,
				heartbeatAt: nowIso,
				expiresAt: expiresIso
			});

			this.db
				.update(daemonLeases)
				.set({
					status: updated.status,
					heartbeatAt: updated.heartbeatAt,
					expiresAt: updated.expiresAt
				})
				.where(
					and(eq(daemonLeases.programSlug, programSlug), eq(daemonLeases.projectId, projectId))
				)
				.run();

			return updated;
		});

		this.events?.publish({ event: 'lease.updated', data: lease });
		return lease;
	}

	releaseLease(
		programSlug: string,
		projectId: string,
		input: LeaseReleaseRequest,
		now: Date = new Date()
	): DaemonLease {
		const nowIso = now.toISOString();
		const nextStatus = input.status ?? 'released';

		const lease = this.db.transaction(() => {
			const row = this.db
				.select()
				.from(daemonLeases)
				.where(
					and(eq(daemonLeases.programSlug, programSlug), eq(daemonLeases.projectId, projectId))
				)
				.get();

			if (!row) {
				throw new CoordinatorError(404, `No lease found for ${programSlug}/${projectId}.`);
			}
			const existing = rowToLease(row);
			if (existing.daemonId !== input.daemonId) {
				throw new CoordinatorError(
					409,
					`Lease is held by daemon "${existing.daemonId}", not "${input.daemonId}".`
				);
			}

			const updated: DaemonLease = DaemonLeaseSchema.parse({
				...existing,
				status: nextStatus,
				heartbeatAt: nowIso,
				expiresAt: nextStatus === 'idle' ? existing.expiresAt : nowIso
			});

			this.db
				.update(daemonLeases)
				.set({
					status: updated.status,
					heartbeatAt: updated.heartbeatAt,
					expiresAt: updated.expiresAt
				})
				.where(
					and(eq(daemonLeases.programSlug, programSlug), eq(daemonLeases.projectId, projectId))
				)
				.run();

			return updated;
		});

		if (nextStatus === 'released' || nextStatus === 'completed') {
			this.events?.publish({
				event: 'lease.released',
				data: { programSlug, projectId, daemonId: input.daemonId }
			});
		} else {
			this.events?.publish({ event: 'lease.updated', data: lease });
		}

		return lease;
	}

	transferLease(
		programSlug: string,
		projectId: string,
		input: LeaseTransferRequest,
		actorReviewerId: string,
		now: Date = new Date()
	): LeaseTransferResponse {
		const nowIso = now.toISOString();
		const expiresIso = new Date(now.getTime() + this.leaseTtlMs).toISOString();

		const outcome = this.db.transaction((): LeaseTransferResponse => {
			const row = this.db
				.select()
				.from(daemonLeases)
				.where(
					and(eq(daemonLeases.programSlug, programSlug), eq(daemonLeases.projectId, projectId))
				)
				.get();

			if (!row) {
				const created: DaemonLease = DaemonLeaseSchema.parse({
					programSlug,
					projectId,
					daemonId: input.targetDaemonId,
					reviewerId: input.targetReviewerId,
					status: 'running',
					acquiredAt: nowIso,
					heartbeatAt: nowIso,
					expiresAt: expiresIso,
					transferredFromDaemonId: null,
					transferredFromReviewerId: null,
					...(input.reason ? { reason: input.reason } : {})
				});
				this.db
					.insert(daemonLeases)
					.values({
						programSlug: created.programSlug,
						projectId: created.projectId,
						daemonId: created.daemonId,
						reviewerId: created.reviewerId,
						status: created.status,
						acquiredAt: created.acquiredAt,
						heartbeatAt: created.heartbeatAt,
						expiresAt: created.expiresAt,
						transferredFromDaemonId: null,
						transferredFromReviewerId: null,
						reason: created.reason ?? null
					})
					.run();
				return { transferred: true, lease: created };
			}

			const existing = rowToLease(row);
			const active = !isLeaseExpired(existing, now.getTime());
			const isOwner = existing.reviewerId === actorReviewerId;

			if (active && !isOwner && !input.force) {
				return {
					transferred: false,
					lease: existing,
					reason: `Active lease is held by "${existing.reviewerId}" (${existing.daemonId}); pass force: true to take over.`
				};
			}

			const updated: DaemonLease = DaemonLeaseSchema.parse({
				programSlug,
				projectId,
				daemonId: input.targetDaemonId,
				reviewerId: input.targetReviewerId,
				status: 'running',
				acquiredAt: nowIso,
				heartbeatAt: nowIso,
				expiresAt: expiresIso,
				transferredFromDaemonId: existing.daemonId,
				transferredFromReviewerId: existing.reviewerId,
				...(input.reason ? { reason: input.reason } : {})
			});

			this.db
				.update(daemonLeases)
				.set({
					daemonId: updated.daemonId,
					reviewerId: updated.reviewerId,
					status: updated.status,
					acquiredAt: updated.acquiredAt,
					heartbeatAt: updated.heartbeatAt,
					expiresAt: updated.expiresAt,
					transferredFromDaemonId: updated.transferredFromDaemonId ?? null,
					transferredFromReviewerId: updated.transferredFromReviewerId ?? null,
					reason: updated.reason ?? null
				})
				.where(
					and(eq(daemonLeases.programSlug, programSlug), eq(daemonLeases.projectId, projectId))
				)
				.run();

			return { transferred: true, lease: updated };
		});

		if (outcome.transferred) {
			this.events?.publish({ event: 'lease.updated', data: outcome.lease });
		}
		return outcome;
	}

	claimProject(
		input: ReviewerClaimRequest,
		now: Date = new Date(),
		force = false
	): ReviewerClaimResponse {
		const nowIso = now.toISOString();

		const outcome = this.db.transaction((): ReviewerClaimResponse => {
			const row = this.db
				.select()
				.from(reviewerClaims)
				.where(
					and(
						eq(reviewerClaims.programSlug, input.programSlug),
						eq(reviewerClaims.projectId, input.projectId)
					)
				)
				.get();

			if (row) {
				const existing = rowToClaim(row);
				const expMs = existing.expiresAt ? Date.parse(existing.expiresAt) : Infinity;
				const expired = Number.isFinite(expMs) && expMs <= now.getTime();
				if (!force && !expired && existing.reviewerId !== input.reviewerId) {
					return {
						claimed: false,
						claim: existing,
						reason: `Project is currently open for review by "${existing.reviewerId}".`
					};
				}

				const updated: ReviewerClaim = ReviewerClaimSchema.parse({
					programSlug: input.programSlug,
					projectId: input.projectId,
					reviewerId: input.reviewerId,
					claimedAt: nowIso,
					ariSynced: input.ariSynced ?? existing.ariSynced,
					...(input.note !== undefined ? { note: input.note } : existing.note ? { note: existing.note } : {})
				});

				this.db
					.update(reviewerClaims)
					.set({
						reviewerId: updated.reviewerId,
						claimedAt: updated.claimedAt,
						expiresAt: updated.expiresAt ?? null,
						ariSynced: updated.ariSynced,
						note: updated.note ?? null
					})
					.where(
						and(
							eq(reviewerClaims.programSlug, input.programSlug),
							eq(reviewerClaims.projectId, input.projectId)
						)
					)
					.run();

				return { claimed: true, claim: updated };
			}

			const created: ReviewerClaim = ReviewerClaimSchema.parse({
				programSlug: input.programSlug,
				projectId: input.projectId,
				reviewerId: input.reviewerId,
				claimedAt: nowIso,
				ariSynced: input.ariSynced ?? false,
				...(input.note ? { note: input.note } : {})
			});

			this.db
				.insert(reviewerClaims)
				.values({
					programSlug: created.programSlug,
					projectId: created.projectId,
					reviewerId: created.reviewerId,
					claimedAt: created.claimedAt,
					expiresAt: null,
					ariSynced: created.ariSynced,
					note: created.note ?? null
				})
				.run();

			return { claimed: true, claim: created };
		});

		if (outcome.claimed) {
			this.events?.publish({ event: 'claim.updated', data: outcome.claim });
		}
		return outcome;
	}

	releaseClaim(
		programSlug: string,
		projectId: string,
		reviewerId: string,
		force = false
	): boolean {
		const deleted = this.db.transaction(() => {
			const row = this.db
				.select()
				.from(reviewerClaims)
				.where(
					and(eq(reviewerClaims.programSlug, programSlug), eq(reviewerClaims.projectId, projectId))
				)
				.get();

			if (!row) return false;
			if (!force && row.reviewerId !== reviewerId) {
				throw new CoordinatorError(
					409,
					`Claim is held by "${row.reviewerId}", not "${reviewerId}".`
				);
			}

			this.db
				.delete(reviewerClaims)
				.where(
					and(eq(reviewerClaims.programSlug, programSlug), eq(reviewerClaims.projectId, projectId))
				)
				.run();
			return true;
		});

		if (deleted) {
			this.events?.publish({
				event: 'claim.released',
				data: { programSlug, projectId, reviewerId }
			});
		}
		return deleted;
	}

	getAssignment(programSlug: string, projectId: string, now: Date = new Date()): ProjectAssignment {
		const leaseRow = this.db
			.select()
			.from(daemonLeases)
			.where(
				and(eq(daemonLeases.programSlug, programSlug), eq(daemonLeases.projectId, projectId))
			)
			.get();
		const claimRow = this.db
			.select()
			.from(reviewerClaims)
			.where(
				and(eq(reviewerClaims.programSlug, programSlug), eq(reviewerClaims.projectId, projectId))
			)
			.get();

		let lease: DaemonLease | null = null;
		if (leaseRow) {
			const parsed = rowToLease(leaseRow);
			lease =
				!TERMINAL_LEASE_STATUSES.has(parsed.status) && isLeaseExpired(parsed, now.getTime())
					? { ...parsed, status: 'expired' }
					: parsed;
		}

		return {
			programSlug,
			projectId,
			daemonLease: lease,
			reviewerClaim: claimRow ? rowToClaim(claimRow) : null
		};
	}

	listAssignments(programSlug?: string, now: Date = new Date()): ProjectAssignment[] {
		const leases = programSlug
			? this.db
					.select()
					.from(daemonLeases)
					.where(eq(daemonLeases.programSlug, programSlug))
					.all()
			: this.db.select().from(daemonLeases).all();
		const claims = programSlug
			? this.db
					.select()
					.from(reviewerClaims)
					.where(eq(reviewerClaims.programSlug, programSlug))
					.all()
			: this.db.select().from(reviewerClaims).all();

		const map = new Map<string, ProjectAssignment>();
		const key = (prog: string, proj: string) => `${prog}\0${proj}`;

		for (const row of leases) {
			const parsed = rowToLease(row);
			const normalized =
				!TERMINAL_LEASE_STATUSES.has(parsed.status) && isLeaseExpired(parsed, now.getTime())
					? { ...parsed, status: 'expired' as const }
					: parsed;
			map.set(key(row.programSlug, row.projectId), {
				programSlug: row.programSlug,
				projectId: row.projectId,
				daemonLease: normalized,
				reviewerClaim: null
			});
		}

		for (const row of claims) {
			const k = key(row.programSlug, row.projectId);
			const existing = map.get(k);
			const parsed = rowToClaim(row);
			if (existing) {
				existing.reviewerClaim = parsed;
			} else {
				map.set(k, {
					programSlug: row.programSlug,
					projectId: row.projectId,
					daemonLease: null,
					reviewerClaim: parsed
				});
			}
		}

		return [...map.values()];
	}

	saveAudit(input: AuditUploadRequest): void {
		const bundle = AuditBundleSchema.parse(input.bundle);
		this.db
			.insert(audits)
			.values({
				fingerprint: input.fingerprint,
				programSlug: bundle.programSlug,
				projectId: bundle.projectId,
				commitSha: bundle.commitSha,
				isPartial: input.isPartial,
				auditedAt: bundle.auditedAt,
				auditedBy: bundle.auditedBy,
				bundleJson: JSON.stringify(bundle)
			})
			.onConflictDoUpdate({
				target: audits.fingerprint,
				set: {
					isPartial: input.isPartial,
					auditedAt: bundle.auditedAt,
					auditedBy: bundle.auditedBy,
					bundleJson: JSON.stringify(bundle)
				}
			})
			.run();

		this.events?.publish({
			event: 'audit.saved',
			data: { fingerprint: input.fingerprint, isPartial: input.isPartial, bundle }
		});
	}

	saveRecommendation(input: RecommendationUploadRequest): void {
		const rec = RecommendationSchema.parse(input.recommendation);
		const session = input.session ? AcpSessionSchema.parse(input.session) : null;

		this.db.transaction(() => {
			if (session) {
				this.db
					.insert(acpSessions)
					.values({
						sessionId: session.sessionId,
						acpSessionId: session.acpSessionId,
						programSlug: session.programSlug,
						projectId: session.projectId,
						ownerReviewerId: session.ownerReviewerId,
						ownerDaemonId: session.ownerDaemonId,
						handedOffFromSessionId: session.handedOffFromSessionId ?? null,
						status: session.status,
						lastCommitSha: session.lastCommitSha ?? null,
						createdAt: session.createdAt,
						updatedAt: session.updatedAt
					})
					.onConflictDoUpdate({
						target: acpSessions.sessionId,
						set: {
							acpSessionId: session.acpSessionId,
							ownerReviewerId: session.ownerReviewerId,
							ownerDaemonId: session.ownerDaemonId,
							handedOffFromSessionId: session.handedOffFromSessionId ?? null,
							status: session.status,
							lastCommitSha: session.lastCommitSha ?? null,
							updatedAt: session.updatedAt
						}
					})
					.run();
			}

			const existing = this.db
				.select({ id: recommendations.recommendationId })
				.from(recommendations)
				.where(eq(recommendations.recommendationId, rec.recommendationId))
				.get();

			if (existing) {
				throw new CoordinatorError(
					409,
					`Recommendation "${rec.recommendationId}" already exists (immutable).`
				);
			}

			this.db
				.insert(recommendations)
				.values({
					recommendationId: rec.recommendationId,
					programSlug: rec.programSlug,
					projectId: rec.projectId,
					commitSha: rec.commitSha,
					sessionId: rec.sessionId,
					createdAt: rec.createdAt,
					payloadJson: JSON.stringify(rec)
				})
				.run();
		});

		this.events?.publish({ event: 'recommendation.created', data: rec });
	}

	appendTranscript(input: TranscriptAppendRequest): number {
		let inserted = 0;
		const validatedEntries: TranscriptEntry[] = [];

		this.db.transaction(() => {
			for (const raw of input.entries) {
				const entry = TranscriptEntrySchema.parse(raw);
				const rows = this.db
					.insert(acpTranscripts)
					.values({
						sessionId: input.sessionId,
						seq: entry.seq,
						at: entry.at,
						kind: entry.kind,
						content: entry.content,
						metadataJson: entry.metadata ? JSON.stringify(entry.metadata) : null
					})
					.onConflictDoNothing()
					.returning({ seq: acpTranscripts.seq })
					.all();
				if (rows.length > 0) {
					inserted += 1;
					validatedEntries.push(entry);
				}
			}
		});

		for (const entry of validatedEntries) {
			this.events?.publish({ event: 'transcript.entry', data: entry });
		}
		return inserted;
	}

	getTranscript(sessionId: string): TranscriptEntry[] {
		return this.db
			.select()
			.from(acpTranscripts)
			.where(eq(acpTranscripts.sessionId, sessionId))
			.orderBy(acpTranscripts.seq)
			.all()
			.map((row) =>
				TranscriptEntrySchema.parse({
					seq: row.seq,
					at: row.at,
					sessionId: row.sessionId,
					kind: row.kind,
					content: row.content,
					...(row.metadataJson
						? { metadata: JSON.parse(row.metadataJson) as Record<string, unknown> }
						: {})
				})
			);
	}

	upsertHumanReview(raw: HumanReview): HumanReview {
		const review = HumanReviewSchema.parse(raw);
		this.db
			.insert(humanReviews)
			.values({
				recommendationId: review.recommendationId,
				programSlug: review.programSlug,
				projectId: review.projectId,
				updatedAt: review.updatedAt,
				payloadJson: JSON.stringify(review)
			})
			.onConflictDoUpdate({
				target: humanReviews.recommendationId,
				set: {
					updatedAt: review.updatedAt,
					payloadJson: JSON.stringify(review)
				}
			})
			.run();

		this.events?.publish({ event: 'human_review.updated', data: review });
		return review;
	}

	clearProjectCache(
		programSlug: string,
		projectId: string
	): { audits: number; sessions: number; recommendations: number; leases: number } {
		return this.db.transaction((tx) => {
			const sessionIds = tx
				.select({ sessionId: acpSessions.sessionId })
				.from(acpSessions)
				.where(and(eq(acpSessions.programSlug, programSlug), eq(acpSessions.projectId, projectId)))
				.all()
				.map((r) => r.sessionId);

			for (const sid of sessionIds) {
				tx.delete(acpTranscripts).where(eq(acpTranscripts.sessionId, sid)).run();
			}

			const deletedAudits = tx
				.delete(audits)
				.where(and(eq(audits.programSlug, programSlug), eq(audits.projectId, projectId)))
				.returning({ id: audits.fingerprint })
				.all().length;
			const deletedSessions = tx
				.delete(acpSessions)
				.where(and(eq(acpSessions.programSlug, programSlug), eq(acpSessions.projectId, projectId)))
				.returning({ id: acpSessions.sessionId })
				.all().length;
			const deletedRecs = tx
				.delete(recommendations)
				.where(
					and(
						eq(recommendations.programSlug, programSlug),
						eq(recommendations.projectId, projectId)
					)
				)
				.returning({ id: recommendations.recommendationId })
				.all().length;
			const deletedLeases = tx
				.delete(daemonLeases)
				.where(and(eq(daemonLeases.programSlug, programSlug), eq(daemonLeases.projectId, projectId)))
				.returning({ id: daemonLeases.projectId })
				.all().length;

			return {
				audits: deletedAudits,
				sessions: deletedSessions,
				recommendations: deletedRecs,
				leases: deletedLeases
			};
		});
	}

	clearAllCache(): { audits: number; sessions: number; recommendations: number; leases: number } {
		return this.db.transaction((tx) => {
			tx.delete(acpTranscripts).run();
			const deletedAudits = tx.delete(audits).returning({ id: audits.fingerprint }).all().length;
			const deletedSessions = tx
				.delete(acpSessions)
				.returning({ id: acpSessions.sessionId })
				.all().length;
			const deletedRecs = tx
				.delete(recommendations)
				.returning({ id: recommendations.recommendationId })
				.all().length;
			const deletedLeases = tx
				.delete(daemonLeases)
				.returning({ id: daemonLeases.projectId })
				.all().length;

			return {
				audits: deletedAudits,
				sessions: deletedSessions,
				recommendations: deletedRecs,
				leases: deletedLeases
			};
		});
	}

	getProjectSnapshot(programSlug: string, projectId: string) {
		const assignment = this.getAssignment(programSlug, projectId);
		const auditRow = this.db
			.select()
			.from(audits)
			.where(and(eq(audits.programSlug, programSlug), eq(audits.projectId, projectId)))
			.orderBy(desc(audits.auditedAt))
			.get();
		const sessionRows = this.db
			.select()
			.from(acpSessions)
			.where(
				and(eq(acpSessions.programSlug, programSlug), eq(acpSessions.projectId, projectId))
			)
			.orderBy(desc(acpSessions.createdAt))
			.all();
		const sessionRow = sessionRows[0] ?? null;
		const sessions = sessionRows.map((s) => {
			const entries = this.db
				.select()
				.from(acpTranscripts)
				.where(eq(acpTranscripts.sessionId, s.sessionId))
				.orderBy(asc(acpTranscripts.seq))
				.all()
				.map((t) =>
					TranscriptEntrySchema.parse({
						seq: t.seq,
						at: t.at,
						sessionId: t.sessionId,
						kind: t.kind,
						content: t.content,
						...(t.metadataJson ? { metadata: JSON.parse(t.metadataJson) } : {})
					})
				);
			return { ...rowToSession(s), entries };
		});
		const recRow = this.db
			.select()
			.from(recommendations)
			.where(
				and(
					eq(recommendations.programSlug, programSlug),
					eq(recommendations.projectId, projectId)
				)
			)
			.orderBy(desc(recommendations.createdAt))
			.get();
		const humanReviewRow = this.db
			.select()
			.from(humanReviews)
			.where(
				and(eq(humanReviews.programSlug, programSlug), eq(humanReviews.projectId, projectId))
			)
			.orderBy(desc(humanReviews.updatedAt))
			.get();

		const latestAudit: AuditBundle | null = auditRow
			? AuditBundleSchema.parse(JSON.parse(auditRow.bundleJson))
			: null;
		const latestRecommendation: Recommendation | null = recRow
			? RecommendationSchema.parse(JSON.parse(recRow.payloadJson))
			: null;
		const latestHumanReview: HumanReview | null = humanReviewRow
			? HumanReviewSchema.parse(JSON.parse(humanReviewRow.payloadJson))
			: null;

		return {
			assignment,
			latestAudit,
			latestSession: sessionRow ? rowToSession(sessionRow) : null,
			sessions,
			latestRecommendation,
			latestHumanReview
		};
	}
}
