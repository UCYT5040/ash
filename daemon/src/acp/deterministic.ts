import { randomUUID } from "node:crypto";
import {
  formatRejectionMessage,
  RecommendationSchema,
  type AuditBundle,
  type CheckResult,
  type Recommendation,
  type RejectMessagesConfig,
} from "@ash/shared";

export function getFailedBlockingChecks(audit: AuditBundle): CheckResult[] {
  return audit.checks.filter((check) => check.severity === "blocker" && check.status === "fail");
}

export interface BuildDeterministicRejectionInput {
  programSlug: string;
  projectId: string;
  commitSha: string;
  failedBlockingChecks: readonly CheckResult[];
  rejectMessages: RejectMessagesConfig;
}

export function buildDeterministicRejection(
  input: BuildDeterministicRejectionInput,
): Recommendation {
  const { failedBlockingChecks } = input;
  const titles = failedBlockingChecks.map((c) => c.title).join(", ");
  const count = failedBlockingChecks.length;
  const draftNote = formatRejectionMessage(input.rejectMessages, {
    decision: "rejected",
    failedChecks: failedBlockingChecks,
  });

  return RecommendationSchema.parse({
    recommendationId: randomUUID(),
    projectId: input.projectId,
    programSlug: input.programSlug,
    commitSha: input.commitSha,
    sessionId: "deterministic",
    source: "deterministic",
    createdAt: new Date().toISOString(),
    decision: "rejected",
    summary: `Blocked by ${count} failed static check${count === 1 ? "" : "s"}: ${titles}.`,
    draftNote,
    internalNote: failedBlockingChecks
      .map((c) => `- ${c.title} (${c.checkId}): ${c.summary}`)
      .join("\n"),
    demoExpectation: "unknown",
    flagDispositions: failedBlockingChecks.map((c) => ({
      checkId: c.checkId,
      action: "uphold",
      reason: c.summary,
    })),
  });
}
