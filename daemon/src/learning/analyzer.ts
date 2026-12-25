import { randomUUID } from "node:crypto";
import {
  ReviewerStyleProfileSchema,
  type ReviewEditLog,
  type ReviewerStyleProfile,
  type ReviewSampleSource,
  type StyleExample,
  type StyleSampleStats,
} from "@ash/shared";
import { z } from "zod";
import { AcpStdioClient } from "../acp/client";
import { buildAcpLaunchArgs, detectAcpProviders } from "../acp/providers";
import type { AcpProvider } from "../config/store";
import { computeSampleStats, type SampledPastReview } from "./sampler";

const styleAnalysisJsonSchema = z.object({
  overallSummary: z.string(),
  mannerisms: z.array(z.string()),
  justificationStyle: z.string(),
  rejectionAuditStyle: z.string().optional(),
  technicalFeaturesStyle: z.string(),
  makerNoteStyle: z.string(),
  rejectMessageStyle: z.string(),
});

function trimSnippet(text: string, maxChars = 600): string {
  const cleaned = text.trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars)}…`;
}

export function selectCuratedExamples(samples: readonly SampledPastReview[]): StyleExample[] {
  const examples: StyleExample[] = [];
  const pushSample = (
    kind: StyleExample["kind"],
    list: readonly SampledPastReview[],
    maxCount: number,
    pickText: (s: SampledPastReview) => string | null,
    opts: { minLength?: number; targetLength?: number } = {},
  ) => {
    const minLength = opts.minLength ?? 12;
    const targetLength = opts.targetLength ?? 220;
    const candidates = list
      .map((s) => ({ s, text: (pickText(s) ?? "").trim() }))
      .filter((x) => x.text.length >= minLength)
      .sort((a, b) => {
        const score = (len: number) => Math.abs(len - targetLength);
        return score(a.text.length) - score(b.text.length);
      });

    for (const item of candidates.slice(0, maxCount)) {
      examples.push({
        id: randomUUID(),
        kind,
        source: item.s.source,
        decision: item.s.decision,
        projectTitle: item.s.projectTitle,
        text: trimSnippet(item.text, 500),
      });
    }
  };

  pushSample(
    "justification",
    samples.filter((s) => s.decision === "approved"),
    3,
    (s) => s.justification,
    { minLength: 12, targetLength: 220 },
  );
  pushSample(
    "rejectionAudit",
    samples.filter((s) => s.decision !== "approved"),
    3,
    (s) => s.justification,
    { minLength: 2, targetLength: 35 },
  );
  // Horizons has no technical features; pull strictly from Ari.
  pushSample(
    "technicalFeatures",
    samples.filter((s) => s.source === "ari" && Boolean(s.technicalFeatures)),
    2,
    (s) => s.technicalFeatures,
    { minLength: 12 },
  );
  pushSample(
    "makerNote",
    samples.filter((s) => s.decision === "approved"),
    2,
    (s) => s.makerNote,
    { minLength: 12 },
  );
  pushSample(
    "rejectMessage",
    samples.filter((s) => s.decision !== "approved"),
    3,
    (s) => s.makerNote,
    { minLength: 12 },
  );

  return examples;
}

export function buildStyleAnalysisPrompt(
  samples: readonly SampledPastReview[],
  stats: StyleSampleStats,
): string {
  const capped = samples.slice(0, 45);
  const formattedSamples = capped.map((s, idx) => {
    const lines = [
      `### Sample ${idx + 1} [${s.source} | ${s.decision}] "${s.projectTitle}"`,
    ];
    if (s.approvedHours !== undefined && s.approvedHours !== null) {
      lines.push(
        `Hours: approved ${s.approvedHours}h${s.trackedHours != null ? ` / tracked ${s.trackedHours}h` : ""}`,
      );
    }
    if (s.justification) {
      lines.push(
        s.decision === "approved"
          ? `Approval Justification: ${trimSnippet(s.justification, 500)}`
          : `Internal Audit Note (${s.decision}): ${trimSnippet(s.justification, 500)}`,
      );
    }
    if (s.source === "ari" && s.technicalFeatures) {
      lines.push(`Technical Features (Ari): ${trimSnippet(s.technicalFeatures, 300)}`);
    }
    if (s.makerNote) {
      lines.push(
        `${s.decision === "approved" ? "Maker Note" : "Reject / Changes Message"}: ${trimSnippet(s.makerNote, 400)}`,
      );
    }
    if (s.deflationReason) {
      lines.push(`Deflation Reason: ${trimSnippet(s.deflationReason, 250)}`);
    }
    return lines.join("\n");
  });

  return [
    "You are analyzing a Hack Club project reviewer's past written reviews so an AI assistant can imitate their authentic, realistic voice instead of writing stiff generic text.",
    "",
    `Sample stats: ${stats.totalCount} total (${stats.ariCount} Ari, ${stats.horizonsCount} Horizons); ${stats.approvedCount} approved, ${stats.changesCount} changes, ${stats.rejectedCount} rejected.`,
    `Average word counts: justification=${stats.avgJustificationWords ?? "n/a"}, rejectionAudit=${stats.avgRejectionAuditWords ?? "n/a"}, techFeatures=${stats.avgTechFeaturesWords ?? "n/a"}, makerNote=${stats.avgMakerNoteWords ?? "n/a"}, rejectMessage=${stats.avgRejectMessageWords ?? "n/a"}.`,
    "",
    "Important: Horizons submissions do NOT have Technical Features. Derive `technicalFeaturesStyle` strictly from Ari samples (or state concisely if no Ari samples are present).",
    "Important: Distinguish approval justifications (`justificationStyle`) from rejection/changes internal audit notes (`rejectionAuditStyle`) — reviewers frequently use ultra-brief informal shorthand (e.g. a few words or one short sentence) for `changes`/`rejected` internal notes and leave `technicalFeatures` empty on non-approvals.",
    "",
    "Examine tone, sentence length, capitalization/punctuation habits, typical greetings/closings, casual vs formal phrasing, recurring phrases/mannerisms, and how they discuss commits/hours/AI/deflation.",
    "",
    "Return ONLY valid JSON (no prose before or after) matching this exact object shape:",
    JSON.stringify(
      {
        overallSummary: "2-3 sentence overview of this reviewer's voice and style",
        mannerisms: [
          "Specific phrasing, punctuation, greeting, or structural habit observed in the samples",
        ],
        justificationStyle: "How they write internal approval justifications",
        rejectionAuditStyle: "How they write internal audit notes for changes-requested and rejected verdicts",
        technicalFeaturesStyle: "How they write technical features (Ari only)",
        makerNoteStyle: "How they write approval maker notes",
        rejectMessageStyle: "How they write changes-requested and rejection notes",
      },
      null,
      2,
    ),
    "",
    "Past review samples:",
    "",
    formattedSamples.join("\n\n"),
  ].join("\n");
}

function extractJsonObject(raw: string): unknown | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function buildFallbackAnalysis(stats: StyleSampleStats): z.infer<typeof styleAnalysisJsonSchema> {
  return {
    overallSummary: `Derived from ${stats.totalCount} past review${stats.totalCount === 1 ? "" : "s"} (${stats.ariCount} Ari, ${stats.horizonsCount} Horizons). Edit these notes freely to refine your voice.`,
    mannerisms: [],
    justificationStyle:
      stats.avgJustificationWords !== undefined
        ? `Aim for roughly ${Math.round(stats.avgJustificationWords)} words per justification, natural and grounded in concrete evidence.`
        : "Write concise, natural justifications grounded in concrete evidence.",
    rejectionAuditStyle:
      stats.avgRejectionAuditWords !== undefined
        ? `Keep internal audit notes for changes/rejections very brief and direct (~${Math.round(stats.avgRejectionAuditWords)} words); leave technical features empty unless needed.`
        : "Keep internal audit notes for changes/rejections very brief and direct (a few words or one short sentence); leave technical features empty unless needed.",
    technicalFeaturesStyle:
      stats.ariCount > 0 && stats.avgTechFeaturesWords !== undefined
        ? `Ari-derived average length is ~${Math.round(stats.avgTechFeaturesWords)} words covering stack and key features.`
        : "No Ari technical features samples were available; write 1–2 concise sentences covering stack and key features.",
    makerNoteStyle:
      stats.avgMakerNoteWords !== undefined
        ? `Keep approval notes warm and direct (~${Math.round(stats.avgMakerNoteWords)} words).`
        : "Keep approval notes warm, direct, and encouraging.",
    rejectMessageStyle:
      stats.avgRejectMessageWords !== undefined
        ? `Keep changes/rejection notes constructive and actionable (~${Math.round(stats.avgRejectMessageWords)} words).`
        : "Keep changes/rejection notes clear, kind, and actionable.",
  };
}

export interface AnalyzeReviewerStyleOptions {
  provider: AcpProvider;
  model: string;
  samples: readonly SampledPastReview[];
  timeoutMs?: number;
  onStatus?: (message: string) => void;
}

export async function analyzeReviewerStyle(
  options: AnalyzeReviewerStyleOptions,
): Promise<ReviewerStyleProfile> {
  const detected = detectAcpProviders().find((p) => p.id === options.provider);
  if (!detected) {
    throw new Error(
      `ACP provider "${options.provider}" is not installed on PATH. Run \`ash acp providers\` to inspect available providers.`,
    );
  }

  const stats = computeSampleStats(options.samples);
  const examples = selectCuratedExamples(options.samples);
  const sourcesUsed = [...new Set(options.samples.map((s) => s.source))] as ReviewSampleSource[];
  const now = new Date().toISOString();

  if (options.samples.length === 0) {
    throw new Error("No past reviews with written notes were found to analyze.");
  }

  const prompt = buildStyleAnalysisPrompt(options.samples, stats);
  let outputBuffer = "";
  const launchArgs = buildAcpLaunchArgs(options.provider, detected.binaryPath, options.model);
  const client = new AcpStdioClient(launchArgs, {
    cwd: process.cwd(),
    callbacks: {
      onAssistantChunk(text) {
        outputBuffer += text;
      },
      onPermissionRequest() {
        return { optionId: null, cancelled: true };
      },
    },
  });

  let analysis: z.infer<typeof styleAnalysisJsonSchema> | null = null;
  try {
    options.onStatus?.(`Analyzing ${options.samples.length} reviews with ${detected.label} (${options.model})...`);
    await client.initialize();
    const session = await client.newSession(process.cwd(), []);
    await client.setModel(session.sessionId, options.model, session.configOptions).catch(() => false);
    await client.prompt(session.sessionId, prompt, options.timeoutMs ?? 180_000);

    const parsedJson = extractJsonObject(outputBuffer);
    if (parsedJson) {
      const validated = styleAnalysisJsonSchema.safeParse(parsedJson);
      if (validated.success) {
        analysis = validated.data;
      }
    }
  } finally {
    await client.close();
  }

  const fallback = buildFallbackAnalysis(stats);
  const finalAnalysis = analysis
    ? {
        ...analysis,
        rejectionAuditStyle: analysis.rejectionAuditStyle?.trim() || fallback.rejectionAuditStyle,
      }
    : fallback;
  return ReviewerStyleProfileSchema.parse({
    ...finalAnalysis,
    examples,
    stats,
    sourcesUsed,
    sampledAt: now,
    updatedAt: now,
  });
}

const editAnalysisJsonSchema = styleAnalysisJsonSchema.extend({
  changeSummary: z.string(),
});

export function buildEditAnalysisPrompt(
  currentProfile: ReviewerStyleProfile | null,
  edits: readonly ReviewEditLog[],
): string {
  const capped = edits.slice(0, 30);
  const formattedEdits = capped.map((edit, idx) => {
    const lines = [
      `### Edit ${idx + 1} [${edit.programSlug}/${edit.projectId} | baseline: ${edit.baselineSource} | ${edit.editCount} save(s) grouped]`,
      `Changed fields: ${edit.changedFields.join(", ")}`,
    ];
    for (const field of edit.changedFields) {
      if (field === "decision") {
        lines.push(`- decision: ${edit.before.decision} -> ${edit.after.decision}`);
      } else if (field === "deflateSeconds") {
        lines.push(
          `- deflateSeconds: ${edit.before.deflateSeconds ?? "null"} -> ${edit.after.deflateSeconds ?? "null"}`,
        );
      } else {
        const b = String(edit.before[field as keyof typeof edit.before] ?? "");
        const a = String(edit.after[field as keyof typeof edit.after] ?? "");
        lines.push(`- ${field} BEFORE: ${trimSnippet(b, 400)}`);
        lines.push(`- ${field} AFTER:  ${trimSnippet(a, 400)}`);
      }
    }
    return lines.join("\n");
  });

  const existingSection = currentProfile
    ? JSON.stringify(
        {
          overallSummary: currentProfile.overallSummary,
          mannerisms: currentProfile.mannerisms,
          justificationStyle: currentProfile.justificationStyle,
          rejectionAuditStyle: currentProfile.rejectionAuditStyle ?? "",
          technicalFeaturesStyle: currentProfile.technicalFeaturesStyle,
          makerNoteStyle: currentProfile.makerNoteStyle,
          rejectMessageStyle: currentProfile.rejectMessageStyle,
        },
        null,
        2,
      )
    : "(No existing style profile yet — create a fresh one strictly from the diffs below.)";

  return [
    "You are refining a Hack Club reviewer's writing style profile by examining recent edits they made to AI-generated review drafts.",
    "Look closely at what changed between BEFORE and AFTER: note if the AI sounded too robotic, verbose, formal, repetitive, missed specific phrasing, or over/under-explained details.",
    "Update the style guidance so future drafts match the reviewer's actual edits cleanly.",
    "",
    "Current style profile:",
    existingSection,
    "",
    "Return ONLY valid JSON (no prose before or after) matching this exact object shape:",
    JSON.stringify(
      {
        changeSummary: "1-2 sentence summary of what changed in the style profile based on these edits",
        overallSummary: "Updated 2-3 sentence overview of the reviewer's voice",
        mannerisms: ["Updated list of concrete habits and phrasing patterns"],
        justificationStyle: "Updated guidance for internal approval justifications",
        rejectionAuditStyle: "Updated guidance for internal audit notes on changes-requested and rejected verdicts",
        technicalFeaturesStyle: "Updated guidance for technical features",
        makerNoteStyle: "Updated guidance for approval maker notes",
        rejectMessageStyle: "Updated guidance for changes-requested and rejection notes",
      },
      null,
      2,
    ),
    "",
    "Recent grouped reviewer edits:",
    "",
    formattedEdits.join("\n\n"),
  ].join("\n");
}

export interface AnalyzeReviewerEditsOptions {
  provider: AcpProvider;
  model: string;
  currentProfile: ReviewerStyleProfile | null;
  edits: readonly ReviewEditLog[];
  timeoutMs?: number;
  onStatus?: (message: string) => void;
}

export async function analyzeReviewerEdits(
  options: AnalyzeReviewerEditsOptions,
): Promise<{ profile: ReviewerStyleProfile; changeSummary: string }> {
  const detected = detectAcpProviders().find((p) => p.id === options.provider);
  if (!detected) {
    throw new Error(
      `ACP provider "${options.provider}" is not installed on PATH. Run \`ash acp providers\` to inspect available providers.`,
    );
  }
  if (options.edits.length === 0) {
    throw new Error("No recent edits were found to analyze.");
  }

  const prompt = buildEditAnalysisPrompt(options.currentProfile, options.edits);
  let outputBuffer = "";
  const launchArgs = buildAcpLaunchArgs(options.provider, detected.binaryPath, options.model);
  const client = new AcpStdioClient(launchArgs, {
    cwd: process.cwd(),
    callbacks: {
      onAssistantChunk(text) {
        outputBuffer += text;
      },
      onPermissionRequest() {
        return { optionId: null, cancelled: true };
      },
    },
  });

  let parsed: z.infer<typeof editAnalysisJsonSchema> | null = null;
  try {
    options.onStatus?.(
      `Analyzing ${options.edits.length} recent edit(s) with ${detected.label} (${options.model})...`,
    );
    await client.initialize();
    const session = await client.newSession(process.cwd(), []);
    await client.setModel(session.sessionId, options.model, session.configOptions).catch(() => false);
    await client.prompt(session.sessionId, prompt, options.timeoutMs ?? 180_000);

    const raw = extractJsonObject(outputBuffer);
    if (raw) {
      const validated = editAnalysisJsonSchema.safeParse(raw);
      if (validated.success) {
        parsed = validated.data;
      }
    }
  } finally {
    await client.close();
  }

  const now = new Date().toISOString();
  const baseProfile = options.currentProfile;
  if (!parsed) {
    throw new Error("ACP agent did not return a valid JSON style refinement.");
  }

  const updatedProfile = ReviewerStyleProfileSchema.parse({
    overallSummary: parsed.overallSummary,
    mannerisms: parsed.mannerisms,
    justificationStyle: parsed.justificationStyle,
    ...(parsed.rejectionAuditStyle?.trim() || baseProfile?.rejectionAuditStyle
      ? { rejectionAuditStyle: parsed.rejectionAuditStyle?.trim() || baseProfile?.rejectionAuditStyle }
      : {}),
    technicalFeaturesStyle: parsed.technicalFeaturesStyle,
    makerNoteStyle: parsed.makerNoteStyle,
    rejectMessageStyle: parsed.rejectMessageStyle,
    examples: baseProfile?.examples ?? [],
    ...(baseProfile?.stats ? { stats: baseProfile.stats } : {}),
    ...(baseProfile?.sourcesUsed ? { sourcesUsed: baseProfile.sourcesUsed } : {}),
    ...(baseProfile?.sampledAt ? { sampledAt: baseProfile.sampledAt } : {}),
    updatedAt: now,
  });

  return {
    profile: updatedProfile,
    changeSummary: parsed.changeSummary,
  };
}
