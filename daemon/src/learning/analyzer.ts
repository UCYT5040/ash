import { randomUUID } from "node:crypto";
import {
  ReviewerStyleProfileSchema,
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
  ) => {
    const candidates = list
      .map((s) => ({ s, text: (pickText(s) ?? "").trim() }))
      .filter((x) => x.text.length >= 12)
      .sort((a, b) => {
        const score = (len: number) => Math.abs(len - 220);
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
  );
  // Horizons has no technical features; pull strictly from Ari.
  pushSample(
    "technicalFeatures",
    samples.filter((s) => s.source === "ari" && Boolean(s.technicalFeatures)),
    2,
    (s) => s.technicalFeatures,
  );
  pushSample(
    "makerNote",
    samples.filter((s) => s.decision === "approved"),
    2,
    (s) => s.makerNote,
  );
  pushSample(
    "rejectMessage",
    samples.filter((s) => s.decision !== "approved"),
    3,
    (s) => s.makerNote,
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
      lines.push(`Justification: ${trimSnippet(s.justification, 500)}`);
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
    `Average word counts: justification=${stats.avgJustificationWords ?? "n/a"}, techFeatures=${stats.avgTechFeaturesWords ?? "n/a"}, makerNote=${stats.avgMakerNoteWords ?? "n/a"}, rejectMessage=${stats.avgRejectMessageWords ?? "n/a"}.`,
    "",
    "Important: Horizons submissions do NOT have Technical Features. Derive `technicalFeaturesStyle` strictly from Ari samples (or state concisely if no Ari samples are present).",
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

  const finalAnalysis = analysis ?? buildFallbackAnalysis(stats);
  return ReviewerStyleProfileSchema.parse({
    ...finalAnalysis,
    examples,
    stats,
    sourcesUsed,
    sampledAt: now,
    updatedAt: now,
  });
}
