import { z } from "zod";

export const DEFAULT_HORIZONS_BASE_URL = "https://horizons.hackclub.com";

// LLM-facing distillation of ~/Documents/review_guidelines.pdf focused on
// justification requirements, technical features, deflation reasoning, and tone.
export const DEFAULT_REVIEW_GUIDE_MARKDOWN = `# Program Review & Justification Guide

## Core Judgment Principles
- Quality influences every decision. Higher-quality or notably unique projects justify themselves and earn more leeway.
- Include supporting extraneous evidence when present (for example, a well-produced demo video).
- Give beginners reasonable leeway on polish and pace — deflate hours proportionally if needed rather than punishing a learning curve.
- Do not unilaterally reject a submission for suspected fraud; flag it for organizer / Fraud Squad escalation and explain the concern neutrally.

## Approval Justifications (\`internalNote\`)
Cover every element below concisely and naturally (do not write a robotic checklist or essay):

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
   - Do not go commit-by-commit in an essay.
4. **AI usage** (~1–3 sentences)
   - Compare the maker's AI disclosure against concrete evidence/tells in the repo.
   - Note which parts appear AI-assisted vs. hand-written and whether automatic or extra AI time deflation applies.
5. **README** (~1 sentence)
   - Reference concrete quality signs (e.g. clear setup instructions, working screenshot, project description).
   - AI-written READMEs are not permitted — flag them so the maker fixes the README before approval (and mention if they already fixed it after feedback).
6. **Prior projects** (~1 sentence)
   - Compare scope/complexity against earlier Unified projects (or the maker's GitHub profile if none appear in Unified).
   - Call out repetitive copy-paste farming (e.g. near-identical sites or platformers).
7. **Time sanity & explicit closing**
   - Scale justification depth to project size: thorough for high-hour projects (>8h), concise for smaller/simpler ones.
   - End explicitly stating either that **all hours were approved** OR that **X hours were deflated from Y hours** (with the reason echoed in \`draftNote\`).

## Technical Features (\`technicalFeatures\`)
- Write 1–2 concise, specific sentences covering the tech stack, key architecture/libraries, and notable capabilities.

## Deflation Reasoning (\`deflationReason\`)
- Keep it brief and concrete: point to which commits looked over-timed or which lapses/gaps did not line up with output.

## Maker-Facing Notes (\`draftNote\`)
- Always stay warm, encouraging, and constructive — even for low-quality or rejected submissions (encourage them to keep building and reshipping).
- When requesting changes, be thorough so issues can be resolved in one pass rather than multiple nitpicky cycles.
- Whenever hours are deflated, always explain why clearly in the maker-facing note as well as the internal justification.`;

export const reviewSampleSourceSchema = z.enum(["ari", "horizons"]);
export type ReviewSampleSource = z.infer<typeof reviewSampleSourceSchema>;

export const reviewExampleKindSchema = z.enum([
  "justification",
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
  avgTechFeaturesWords: z.number().nonnegative().optional(),
  avgMakerNoteWords: z.number().nonnegative().optional(),
  avgRejectMessageWords: z.number().nonnegative().optional(),
});
export type StyleSampleStats = z.infer<typeof StyleSampleStatsSchema>;

export const ReviewerStyleProfileSchema = z.object({
  overallSummary: z.string(),
  mannerisms: z.array(z.string()),
  justificationStyle: z.string(),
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
