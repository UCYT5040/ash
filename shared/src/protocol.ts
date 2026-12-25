import { z } from "zod";
import {
  AcpSessionSchema,
  HumanReviewSchema,
  RecommendationSchema,
  TranscriptEntrySchema,
} from "./acp";
import { AuditBundleSchema, DemoStateSchema } from "./checks";
import {
  DaemonLeaseSchema,
  daemonLeaseStatusSchema,
  LeaseTransferRequestSchema,
  ReviewerClaimSchema,
} from "./coordination";

// --- REST Request/Response DTOs (Daemon <-> SvelteKit Coordinator) -----------

export const DaemonRegisterRequestSchema = z.object({
  daemonId: z.string().min(1),
  reviewerId: z.string().min(1),
  version: z.string().min(1),
  platform: z.string().min(1),
  sandboxMode: z.enum(["container", "host"]),
  programs: z.array(z.string().min(1)),
});
export type DaemonRegisterRequest = z.infer<typeof DaemonRegisterRequestSchema>;

export const DaemonRegisterResponseSchema = z.object({
  ok: z.literal(true),
  daemonId: z.string().min(1),
  serverTime: z.string().datetime(),
  heartbeatIntervalMs: z.number().int().positive(),
  leaseTtlMs: z.number().int().positive(),
});
export type DaemonRegisterResponse = z.infer<typeof DaemonRegisterResponseSchema>;

export const LeaseAcquireRequestSchema = z.object({
  daemonId: z.string().min(1),
  reviewerId: z.string().min(1),
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  ttlMs: z.number().int().positive().optional(),
});
export type LeaseAcquireRequest = z.infer<typeof LeaseAcquireRequestSchema>;

export const LeaseAcquireResponseSchema = z.discriminatedUnion("acquired", [
  z.object({
    acquired: z.literal(true),
    lease: DaemonLeaseSchema,
  }),
  z.object({
    acquired: z.literal(false),
    lease: DaemonLeaseSchema,
    reason: z.string(),
  }),
]);
export type LeaseAcquireResponse = z.infer<typeof LeaseAcquireResponseSchema>;

export const LeaseHeartbeatRequestSchema = z.object({
  daemonId: z.string().min(1),
  status: daemonLeaseStatusSchema,
  ttlMs: z.number().int().positive().optional(),
});
export type LeaseHeartbeatRequest = z.infer<typeof LeaseHeartbeatRequestSchema>;

export const LeaseReleaseRequestSchema = z.object({
  daemonId: z.string().min(1),
  status: z.enum(["idle", "completed", "released"]).optional(),
});
export type LeaseReleaseRequest = z.infer<typeof LeaseReleaseRequestSchema>;

export const LeaseTransferResponseSchema = z.discriminatedUnion("transferred", [
  z.object({
    transferred: z.literal(true),
    lease: DaemonLeaseSchema,
  }),
  z.object({
    transferred: z.literal(false),
    lease: DaemonLeaseSchema,
    reason: z.string(),
  }),
]);
export type LeaseTransferResponse = z.infer<typeof LeaseTransferResponseSchema>;

export const ReviewerClaimRequestSchema = z.object({
  reviewerId: z.string().min(1),
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  ariSynced: z.boolean().optional(),
  note: z.string().optional(),
});
export type ReviewerClaimRequest = z.infer<typeof ReviewerClaimRequestSchema>;

export const ReviewerClaimResponseSchema = z.discriminatedUnion("claimed", [
  z.object({
    claimed: z.literal(true),
    claim: ReviewerClaimSchema,
  }),
  z.object({
    claimed: z.literal(false),
    claim: ReviewerClaimSchema,
    reason: z.string(),
  }),
]);
export type ReviewerClaimResponse = z.infer<typeof ReviewerClaimResponseSchema>;

export const AuditUploadRequestSchema = z.object({
  fingerprint: z.string().min(1),
  isPartial: z.boolean(),
  bundle: AuditBundleSchema,
});
export type AuditUploadRequest = z.infer<typeof AuditUploadRequestSchema>;

export const RecommendationUploadRequestSchema = z.object({
  recommendation: RecommendationSchema,
  session: AcpSessionSchema.optional(),
});
export type RecommendationUploadRequest = z.infer<typeof RecommendationUploadRequestSchema>;

export const TranscriptAppendRequestSchema = z.object({
  sessionId: z.string().min(1),
  entries: z.array(TranscriptEntrySchema).min(1),
});
export type TranscriptAppendRequest = z.infer<typeof TranscriptAppendRequestSchema>;

export const DemoCommandRequestSchema = z.object({
  action: z.enum(["launch", "stop"]),
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  daemonId: z.string().min(1),
});
export type DemoCommandRequest = z.infer<typeof DemoCommandRequestSchema>;

export const DemoCommandResponseSchema = z.object({
  ok: z.boolean(),
  state: DemoStateSchema,
  error: z.string().optional(),
});
export type DemoCommandResponse = z.infer<typeof DemoCommandResponseSchema>;

export const LeaseTransferBodySchema = LeaseTransferRequestSchema;

// --- Server-Sent Events (SSE) Push Stream ------------------------------------

export const SseEventSchema = z.discriminatedUnion("event", [
  z.object({
    event: z.literal("lease.updated"),
    data: DaemonLeaseSchema,
  }),
  z.object({
    event: z.literal("lease.released"),
    data: z.object({
      programSlug: z.string().min(1),
      projectId: z.string().min(1),
      daemonId: z.string().min(1),
    }),
  }),
  z.object({
    event: z.literal("claim.updated"),
    data: ReviewerClaimSchema,
  }),
  z.object({
    event: z.literal("claim.released"),
    data: z.object({
      programSlug: z.string().min(1),
      projectId: z.string().min(1),
      reviewerId: z.string().min(1),
    }),
  }),
  z.object({
    event: z.literal("audit.saved"),
    data: z.object({
      fingerprint: z.string().min(1),
      isPartial: z.boolean(),
      bundle: AuditBundleSchema,
    }),
  }),
  z.object({
    event: z.literal("recommendation.created"),
    data: RecommendationSchema,
  }),
  z.object({
    event: z.literal("human_review.updated"),
    data: HumanReviewSchema,
  }),
  z.object({
    event: z.literal("transcript.entry"),
    data: TranscriptEntrySchema,
  }),
  z.object({
    event: z.literal("demo.state"),
    data: DemoStateSchema,
  }),
  z.object({
    event: z.literal("heartbeat"),
    data: z.object({
      serverTime: z.string().datetime(),
    }),
  }),
]);
export type SseEvent = z.infer<typeof SseEventSchema>;

// --- Web <-> Local Daemon Pairing Payload ------------------------------------

// Port 4190 (ManageSieve) is blocked by Firefox/WHATWG Fetch; use 4290 instead.
export const DEFAULT_DAEMON_PORT = 4290;

export const DaemonPairingPayloadSchema = z.object({
  daemonToken: z.string().min(16),
  coordinatorUrl: z.string().url().optional(),
  coordinatorToken: z.string().min(1).optional(),
  reviewerId: z.string().min(1).optional(),
  webOrigin: z.string().url().optional(),
});
export type DaemonPairingPayload = z.infer<typeof DaemonPairingPayloadSchema>;
