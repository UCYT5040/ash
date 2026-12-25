import { z } from "zod";

export const daemonLeaseStatusSchema = z.enum([
  "running",
  "idle",
  "completed",
  "expired",
  "released",
]);
export type DaemonLeaseStatus = z.infer<typeof daemonLeaseStatusSchema>;

// Prevents two daemons from triaging/auditing the same project concurrently.
export const DaemonLeaseSchema = z.object({
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  daemonId: z.string().min(1),
  reviewerId: z.string().min(1),
  status: daemonLeaseStatusSchema,
  acquiredAt: z.string().datetime(),
  heartbeatAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  transferredFromDaemonId: z.string().min(1).nullable().optional(),
  transferredFromReviewerId: z.string().min(1).nullable().optional(),
  reason: z.string().optional(),
});
export type DaemonLease = z.infer<typeof DaemonLeaseSchema>;

export const LeaseTransferRequestSchema = z.object({
  targetDaemonId: z.string().min(1),
  targetReviewerId: z.string().min(1),
  force: z.boolean().optional(),
  reason: z.string().optional(),
});
export type LeaseTransferRequest = z.infer<typeof LeaseTransferRequestSchema>;

// Tracks which reviewer actively has a project open in the SvelteKit dashboard.
export const ReviewerClaimSchema = z.object({
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  reviewerId: z.string().min(1),
  claimedAt: z.string().datetime(),
  expiresAt: z.string().datetime().optional(),
  ariSynced: z.boolean(),
  note: z.string().optional(),
});
export type ReviewerClaim = z.infer<typeof ReviewerClaimSchema>;

export const ProjectAssignmentSchema = z.object({
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  daemonLease: DaemonLeaseSchema.nullable(),
  reviewerClaim: ReviewerClaimSchema.nullable(),
});
export type ProjectAssignment = z.infer<typeof ProjectAssignmentSchema>;

// Internal ASH reviewer-to-reviewer comments (visible to LLMs, never submitted to Ari).
export const ReviewerCommentSchema = z.object({
  commentId: z.string().min(1),
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  authorReviewerId: z.string().min(1),
  authorName: z.string().nullable().optional(),
  body: z.string().min(1).max(4000),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ReviewerComment = z.infer<typeof ReviewerCommentSchema>;
