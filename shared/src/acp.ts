import { z } from "zod";

export const recommendationDecisionSchema = z.enum([
  "approved",
  "changes",
  "rejected",
]);
export type RecommendationDecision = z.infer<typeof recommendationDecisionSchema>;

export const demoExpectationSchema = z.enum([
  "works",
  "mostly_works",
  "broken",
  "unknown",
]);
export type DemoExpectation = z.infer<typeof demoExpectationSchema>;

export const flagDispositionActionSchema = z.enum(["uphold", "dismiss"]);
export type FlagDispositionAction = z.infer<typeof flagDispositionActionSchema>;

export const FlagDispositionSchema = z.object({
  checkId: z.string().min(1),
  action: flagDispositionActionSchema,
  reason: z.string().min(1),
});
export type FlagDisposition = z.infer<typeof FlagDispositionSchema>;

const recommendationFieldValueSchema = z.union([
  z.string(),
  z.boolean(),
  z.array(z.string()),
]);

export const recommendationSourceSchema = z.enum(["acp", "deterministic"]);
export type RecommendationSource = z.infer<typeof recommendationSourceSchema>;

// Immutable ACP output aligned with Ari's review form fields.
export const RecommendationSchema = z.object({
  recommendationId: z.string().min(1),
  projectId: z.string().min(1),
  programSlug: z.string().min(1),
  commitSha: z.string().min(1),
  sessionId: z.string().min(1),
  source: recommendationSourceSchema.optional(),
  createdAt: z.string().datetime(),
  decision: recommendationDecisionSchema,
  confidence: z.number().min(0).max(1).optional(),
  summary: z.string().min(1),
  draftNote: z.string(),
  internalNote: z.string().optional(),
  technicalFeatures: z.string().optional(),
  deflateSeconds: z.number().nonnegative().nullable().optional(),
  deflationReason: z.string().optional(),
  demoExpectation: demoExpectationSchema,
  flagDispositions: z.array(FlagDispositionSchema),
  customFields: z.record(recommendationFieldValueSchema).optional(),
  checks: z.array(z.boolean()).optional(),
});
export type Recommendation = z.infer<typeof RecommendationSchema>;

export const humanReviewStatusSchema = z.enum([
  "pending",
  "accepted",
  "edited",
  "overridden",
  "sent",
]);
export type HumanReviewStatus = z.infer<typeof humanReviewStatusSchema>;

export const EditedReviewDraftSchema = z.object({
  note: z.string(),
  audit: z.string().optional(),
  technicalFeatures: z.string().optional(),
  deflateSeconds: z.number().nonnegative().nullable().optional(),
  deflationReason: z.string().optional(),
  customFields: z.record(recommendationFieldValueSchema).optional(),
  checks: z.array(z.boolean()).optional(),
});
export type EditedReviewDraft = z.infer<typeof EditedReviewDraftSchema>;

// Mutable human review lifecycle kept separate from ACP's immutable recommendation.
export const HumanReviewSchema = z.object({
  recommendationId: z.string().min(1),
  projectId: z.string().min(1),
  programSlug: z.string().min(1),
  reviewerId: z.string().min(1),
  status: humanReviewStatusSchema,
  updatedAt: z.string().datetime(),
  submittedAt: z.string().datetime().optional(),
  finalDecision: recommendationDecisionSchema.optional(),
  editedDraft: EditedReviewDraftSchema.optional(),
});
export type HumanReview = z.infer<typeof HumanReviewSchema>;

export const acpSessionStatusSchema = z.enum([
  "idle",
  "running",
  "completed",
  "handed_off",
  "error",
]);
export type AcpSessionStatus = z.infer<typeof acpSessionStatusSchema>;

// Keyed logically by (programSlug, projectId) so sessions persist across reships.
export const AcpSessionSchema = z.object({
  sessionId: z.string().min(1),
  acpSessionId: z.string().min(1).nullable(),
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  ownerReviewerId: z.string().min(1),
  ownerDaemonId: z.string().min(1),
  handedOffFromSessionId: z.string().min(1).nullable().optional(),
  status: acpSessionStatusSchema,
  lastCommitSha: z.string().min(1).nullable().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type AcpSession = z.infer<typeof AcpSessionSchema>;

export const transcriptEntryKindSchema = z.enum([
  "user",
  "assistant",
  "tool_call",
  "tool_result",
  "decision",
  "system",
]);
export type TranscriptEntryKind = z.infer<typeof transcriptEntryKindSchema>;

export const TranscriptEntrySchema = z.object({
  seq: z.number().int().nonnegative(),
  at: z.string().datetime(),
  sessionId: z.string().min(1),
  kind: transcriptEntryKindSchema,
  content: z.string(),
  metadata: z.record(z.unknown()).optional(),
});
export type TranscriptEntry = z.infer<typeof TranscriptEntrySchema>;

export const AcpAvailableCommandSchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  input: z.object({ hint: z.string().optional() }).optional(),
});
export type AcpAvailableCommand = z.infer<typeof AcpAvailableCommandSchema>;
