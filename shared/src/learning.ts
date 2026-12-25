import { z } from "zod";

export const DEFAULT_HORIZONS_BASE_URL = "https://horizons.hackclub.com";

// LLM-facing distillation of ~/Documents/review_guidelines.pdf focused on
// justification requirements, technical features, deflation reasoning, and tone.
export const DEFAULT_REVIEW_GUIDE_MARKDOWN = `# Program Review & Justification Guide

## Core Judgment Principles
- Quality influences every decision. Higher-quality or notably unique projects justify themselves and earn more leeway.
- **Default to deflation:** when in doubt about tracked hours, deflate. Give the maker the benefit of the doubt on intent, not on the hour count.
- Include supporting extraneous evidence when present (for example, a well-produced demo video).
- Give beginners reasonable leeway on polish and pace — deflate hours proportionally if needed rather than punishing a learning curve.
- Do not unilaterally reject a submission for suspected fraud; flag it for organizer / Fraud Squad escalation and explain the concern neutrally.

## Approval Justifications (\`internalNote\`)
Keep \`internalNote\` purely factual and verifiable during a spot-check — do not put maker encouragement or praise fluff inside \`internalNote\` (save warmth for \`draftNote\`). Cover every element below concisely and naturally (do not write a robotic checklist or essay):

1. **What is the project?** (~1 sentence)
   - Avoid generic labels like "it's a portfolio website." Say what it actually does.
   - May be kept brief if thoroughly covered in \`technicalFeatures\`.
2. **Does it work?** (~1 sentence)
   - Describe concretely what was tested (or expected to work) and on which platform.
   - For releases, mention the distribution method (e.g. GitHub Releases).
   - If the project can only be verified via a demo video, note that explicitly and flag for organizer check-in.
3. **Commits & tracked time** (~1–2 sentences)
   - Do NOT just restate "X commits and Y hours" — interpret what the numbers show.
   - Note commit spacing, diff substance, obvious outliers (e.g. tiny commits with 4h attached or large pre-commit gaps), and genre norms (game-engine projects naturally have fewer commits).
   - **Art/asset cap:** only core project assets count toward approved time, capped at **30% of approved hours**.
   - **Coding Lapses:** if Lapse clips are present, note clip count, total duration, and links, and remind the human reviewer to verify on-task time (ACP cannot watch Lapse videos directly).
   - Do not go commit-by-commit in an essay.
4. **AI usage** (~1–3 sentences)
   - Compare the maker's AI disclosure against concrete evidence/tells in the repo.
   - Note which parts appear AI-assisted vs. hand-written.
   - **AI-coding cap:** deflate AI-coding Hackatime time to at most **⅓** unless strong evidence justifies more.
5. **README** (~1 sentence)
   - Reference concrete quality signs (e.g. clear setup instructions, working screenshot, project description).
   - AI-written READMEs are not permitted — flag them so the maker fixes the README before approval (and mention if they already fixed it after feedback).
6. **Prior projects** (~1 sentence)
   - Compare scope/complexity against earlier Unified projects (or the maker's GitHub profile if none appear in Unified).
   - Call out repetitive copy-paste farming (e.g. near-identical sites or platformers).
7. **Time sanity & explicit closing**
   - Scale justification depth to project size: thorough for high-hour projects (>8h), concise for smaller/simpler ones.
   - End explicitly stating either that **all hours were approved** OR that **X hours were deflated from Y hours** (with the reason echoed in \`draftNote\`).

## Rejection & Changes Internal Notes (\`internalNote\`)
- For \`changes\` and \`rejected\` decisions, \`internalNote\` should be **very brief and direct** — typically 2–15 words (a short phrase or single sentence like \`"ai readme"\`, \`"bad screenshot"\`, \`"does not work, error"\`, \`"slop"\`, \`"voyage double dip"\`), **not** a 7-part approval justification.
- Only expand to 2–4 sentences when documenting nuanced or high-stakes evidence that a spot-checker or future reviewer needs (for example, cross-program double-dipping links and hour math, subtle AI-generation commit evidence, or post-deflation minimum-hour math).
- Leave \`technicalFeatures\` empty (\`""\`) on \`changes\` and \`rejected\` recommendations unless specifically needed.

## Technical Features (\`technicalFeatures\`)
- Write 1–2 concise, specific sentences covering concrete capabilities, architecture, and key libraries — not just listing a framework or language.
- Good: "Canvas-based 2D platformer with custom AABB collision, tilemap loader, and localStorage ghost replays built in TypeScript."
- Bad: "Built with HTML, CSS, and JavaScript" or "Uses React."

## Deflation Reasoning (\`deflationReason\`)
- Do **not** propose custom deflations on \`changes\` or \`rejected\` decisions — leave \`deflateSeconds\` omitted/null and keep Ari's default/prefilled deflation note (if any).
- \`deflationReason\` is **optional** (leave empty/omitted) when \`0h\` are deflated AND Ari has no automatic AI or Fraud Squad cut.
- When Ari prefills a deflation reason (from Fraud Squad, automatic ⅓ AI-coding discounting, or an existing draft), **preserve that prefilled text as the base** and only append to or lightly edit it if recommending additional deflation (or keep it intact if no extra deflation is needed).
- Keep any added deflation note brief and concrete: point to which commits looked over-timed or which lapses/gaps did not line up with output.

## Maker-Facing Notes (\`draftNote\`)
- Always stay warm, encouraging, and constructive — even for low-quality or rejected submissions (encourage them to keep building and reshipping).
- When requesting changes, be thorough so issues can be resolved in one pass rather than multiple nitpicky cycles.
- Whenever hours are deflated, always explain why clearly in the maker-facing note as well as the internal justification.`;

export const reviewSampleSourceSchema = z.enum(["ari", "horizons"]);
export type ReviewSampleSource = z.infer<typeof reviewSampleSourceSchema>;

export const reviewExampleKindSchema = z.enum([
  "justification",
  "rejectionAudit",
  "technicalFeatures",
  "makerNote",
  "rejectMessage",
]);
export type ReviewExampleKind = z.infer<typeof reviewExampleKindSchema>;

export const StyleExampleSchema = z.object({
  id: z.string().min(1),
  kind: reviewExampleKindSchema,
  source: reviewSampleSourceSchema,
  decision: z.enum(["approved", "changes", "rejected"]),
  projectTitle: z.string().optional(),
  text: z.string().min(1),
});
export type StyleExample = z.infer<typeof StyleExampleSchema>;

export const StyleSampleStatsSchema = z.object({
  ariCount: z.number().int().nonnegative(),
  horizonsCount: z.number().int().nonnegative(),
  totalCount: z.number().int().nonnegative(),
  approvedCount: z.number().int().nonnegative(),
  changesCount: z.number().int().nonnegative(),
  rejectedCount: z.number().int().nonnegative(),
  avgJustificationWords: z.number().nonnegative().optional(),
  avgRejectionAuditWords: z.number().nonnegative().optional(),
  avgTechFeaturesWords: z.number().nonnegative().optional(),
  avgMakerNoteWords: z.number().nonnegative().optional(),
  avgRejectMessageWords: z.number().nonnegative().optional(),
});
export type StyleSampleStats = z.infer<typeof StyleSampleStatsSchema>;

export const ReviewerStyleProfileSchema = z.object({
  overallSummary: z.string(),
  mannerisms: z.array(z.string()),
  justificationStyle: z.string(),
  rejectionAuditStyle: z.string().optional(),
  technicalFeaturesStyle: z.string(),
  makerNoteStyle: z.string(),
  rejectMessageStyle: z.string(),
  examples: z.array(StyleExampleSchema),
  stats: StyleSampleStatsSchema.optional(),
  sourcesUsed: z.array(reviewSampleSourceSchema).optional(),
  sampledAt: z.string().datetime().optional(),
  updatedAt: z.string().datetime(),
});
export type ReviewerStyleProfile = z.infer<typeof ReviewerStyleProfileSchema>;

export const ProgramReviewGuideSchema = z.object({
  programSlug: z.string().min(1),
  content: z.string(),
  updatedAt: z.string().datetime(),
  updatedBy: z.string().nullable().optional(),
});
export type ProgramReviewGuide = z.infer<typeof ProgramReviewGuideSchema>;

export const LearningContextSchema = z.object({
  programSlug: z.string().min(1),
  reviewGuide: ProgramReviewGuideSchema,
  styleProfile: ReviewerStyleProfileSchema.nullable(),
});
export type LearningContext = z.infer<typeof LearningContextSchema>;

export const LearningTrainRequestSchema = z
  .object({
    ari: z
      .object({
        enabled: z.boolean(),
        programs: z.array(z.string().min(1)).default([]),
        limit: z.number().int().min(1).max(100).default(30),
        mineOnly: z.boolean().default(true),
      })
      .optional(),
    horizons: z
      .object({
        enabled: z.boolean(),
        baseUrl: z.string().url().optional(),
        limit: z.number().int().min(1).max(100).default(30),
        mineOnly: z.boolean().default(true),
      })
      .optional(),
  })
  .refine(
    (val) => Boolean(val.ari?.enabled || val.horizons?.enabled),
    "Enable at least one source (Ari or Horizons) to sample reviews.",
  );
export type LearningTrainRequest = z.infer<typeof LearningTrainRequestSchema>;

// --- Grouped Edit Logs, Activity Logs & Global Static-Check Gap Reports -----

export const ReviewDraftSnapshotSchema = z.object({
  decision: z.enum(["approved", "changes", "rejected"]),
  note: z.string(),
  audit: z.string(),
  technicalFeatures: z.string(),
  deflateSeconds: z.number().nonnegative().nullable(),
  deflationReason: z.string(),
});
export type ReviewDraftSnapshot = z.infer<typeof ReviewDraftSnapshotSchema>;

export const editBaselineSourceSchema = z.enum(["acp", "deterministic", "human"]);
export type EditBaselineSource = z.infer<typeof editBaselineSourceSchema>;

export const ReviewEditLogSchema = z.object({
  editId: z.string().min(1),
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  projectTitle: z.string().nullable().optional(),
  recommendationId: z.string().min(1),
  reviewerId: z.string().min(1),
  baselineSource: editBaselineSourceSchema,
  before: ReviewDraftSnapshotSchema,
  after: ReviewDraftSnapshotSchema,
  changedFields: z.array(z.string()),
  editCount: z.number().int().positive(),
  firstEditedAt: z.string().datetime(),
  lastEditedAt: z.string().datetime(),
  analyzedAt: z.string().datetime().nullable().optional(),
});
export type ReviewEditLog = z.infer<typeof ReviewEditLogSchema>;

export const ActivityLogSchema = z.object({
  logId: z.string().min(1),
  reviewerId: z.string().min(1),
  action: z.string().min(1),
  targetType: z.string().min(1),
  targetId: z.string().min(1),
  programSlug: z.string().nullable().optional(),
  projectId: z.string().nullable().optional(),
  details: z.record(z.unknown()).optional(),
  createdAt: z.string().datetime(),
});
export type ActivityLog = z.infer<typeof ActivityLogSchema>;

export const globalCheckReportStatusSchema = z.enum(["open", "resolved", "dismissed"]);
export type GlobalCheckReportStatus = z.infer<typeof globalCheckReportStatusSchema>;

export const globalCheckReportCategorySchema = z.enum([
  "missing_check",
  "false_positive",
  "false_negative",
  "check_improvement",
]);
export type GlobalCheckReportCategory = z.infer<typeof globalCheckReportCategorySchema>;

export const globalCheckReportTriggerSchema = z.enum(["acp_observation", "human_feedback"]);
export type GlobalCheckReportTrigger = z.infer<typeof globalCheckReportTriggerSchema>;

export const GlobalCheckReportCreateSchema = z.object({
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  sessionId: z.string().min(1).optional(),
  title: z.string().min(3).max(160),
  category: globalCheckReportCategorySchema,
  trigger: globalCheckReportTriggerSchema,
  suggestedCheckId: z.string().min(1).max(80).optional(),
  description: z.string().min(10).max(2000),
  evidence: z.string().max(1000).optional(),
});
export type GlobalCheckReportCreate = z.infer<typeof GlobalCheckReportCreateSchema>;

export const GlobalCheckReportSchema = GlobalCheckReportCreateSchema.extend({
  reportId: z.string().min(1),
  reportedByReviewerId: z.string().min(1),
  status: globalCheckReportStatusSchema,
  resolutionNote: z.string().nullable().optional(),
  resolvedByReviewerId: z.string().nullable().optional(),
  resolvedAt: z.string().datetime().nullable().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type GlobalCheckReport = z.infer<typeof GlobalCheckReportSchema>;

export const AnalyzeEditsRequestSchema = z.object({
  limit: z.number().int().min(1).max(50).default(20),
  includeAnalyzed: z.boolean().default(false),
});
export type AnalyzeEditsRequest = z.infer<typeof AnalyzeEditsRequestSchema>;
