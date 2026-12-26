import { z } from "zod";

export const checkStatusSchema = z.enum([
  "pass",
  "fail",
  "warn",
  "skip",
  "error",
]);
export type CheckStatus = z.infer<typeof checkStatusSchema>;

export const checkSeveritySchema = z.enum([
  "info",
  "warning", // this may be lead to rejection or deflation
  "blocker", // this leads to rejection
]);
export type CheckSeverity = z.infer<typeof checkSeveritySchema>;

export const checkTierSchema = z.enum(["static", "runtime", "acp"]);
export type CheckTier = z.infer<typeof checkTierSchema>;

export const CheckEvidenceSchema = z.object({
  type: z.enum(["text", "code", "metric", "screenshot", "link"]),
  label: z.string(),
  value: z.string(),
});
export type CheckEvidence = z.infer<typeof CheckEvidenceSchema>;

export const CheckResultSchema = z.object({
  checkId: z.string(),
  title: z.string(),
  status: checkStatusSchema,
  severity: checkSeveritySchema,
  tier: checkTierSchema,
  summary: z.string(),
  evidence: z.array(CheckEvidenceSchema).optional(),
  durationMs: z.number().nonnegative(),
});
export type CheckResult = z.infer<typeof CheckResultSchema>;

export const demoLaunchModeSchema = z.enum([
  "browser",
  "terminal",
  "gui",
  "none",
]);
export type DemoLaunchMode = z.infer<typeof demoLaunchModeSchema>;

export const demoRecipeConfidenceSchema = z.enum(["high", "medium", "low"]);
export type DemoRecipeConfidence = z.infer<typeof demoRecipeConfidenceSchema>;

export const DemoRecipeSchema = z.object({
  kind: z.enum(["live-url", "local", "other"]),
  source: z.enum(["deterministic", "acp"]),
  confidence: demoRecipeConfidenceSchema.optional(),
  launchMode: demoLaunchModeSchema.optional(),
  url: z.string().url().optional(),
  cwd: z.string().optional(),
  image: z.string().min(1).optional(),
  installCmd: z.string().optional(),
  buildCmd: z.string().optional(),
  startCmd: z.string().optional(),
  stopCmd: z.string().optional(),
  env: z.record(z.string()).optional(),
  port: z.number().int().positive().optional(),
  notes: z.array(z.string()).optional(),
});
export type DemoRecipe = z.infer<typeof DemoRecipeSchema>;

export const demoStatusSchema = z.enum([
  "idle",
  "preparing",
  "running",
  "stopping",
  "stopped",
  "error",
]);
export type DemoStatus = z.infer<typeof demoStatusSchema>;

export const DemoStateSchema = z.object({
  projectId: z.string().min(1),
  programSlug: z.string().min(1),
  status: demoStatusSchema,
  launchMode: demoLaunchModeSchema.optional(),
  url: z.string().url().optional(),
  sessionId: z.string().optional(),
  startedAt: z.string().datetime().optional(),
  stoppedAt: z.string().datetime().optional(),
  lastError: z.string().optional(),
});
export type DemoState = z.infer<typeof DemoStateSchema>;

export const AuditBundleSchema = z.object({
  projectId: z.string(),
  programSlug: z.string(),
  commitSha: z.string(),
  auditedAt: z.string().datetime(),
  auditedBy: z.string(),
  sandboxMode: z.enum(["container", "host"]), // for `live-url` apps, this represents the browser (i.e., do we use the user's default browser, or an automated Chromium instance)
  checks: z.array(CheckResultSchema),
  demoRecipe: DemoRecipeSchema.nullable(),
  artifacts: z.array(
    z.object({
      id: z.string(),
      kind: z.enum(["screenshot", "log"]),
      mime: z.string(),
    }),
  ),
});
export type AuditBundle = z.infer<typeof AuditBundleSchema>;
