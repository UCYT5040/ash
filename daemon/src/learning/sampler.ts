import type { ReviewSampleSource, StyleSampleStats } from "@ash/shared";
import type { AriAdapter } from "../ari/adapter";
import type { HorizonsAdapter } from "../horizons/adapter";

export interface SampledPastReview {
  source: ReviewSampleSource;
  id: string;
  projectTitle: string;
  decision: "approved" | "changes" | "rejected";
  approvedHours?: number | null;
  trackedHours?: number | null;
  justification: string;
  technicalFeatures: string | null;
  makerNote: string;
  deflationReason?: string | null;
  reviewedAt?: string | null;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;

  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx]!, idx);
    }
  });
  await Promise.all(workers);
  return results;
}

function pickBalanced<T>(
  approved: readonly T[],
  nonApproved: readonly T[],
  limit: number,
): T[] {
  if (limit <= 0) return [];
  const targetNonApproved = Math.min(nonApproved.length, Math.max(1, Math.round(limit * 0.35)));
  const targetApproved = Math.min(approved.length, limit - targetNonApproved);
  const remaining = limit - targetApproved - targetNonApproved;

  const pickedApproved = approved.slice(0, targetApproved + Math.max(0, remaining));
  const usedRemaining = pickedApproved.length - targetApproved;
  const extraNonApproved = Math.max(0, remaining - usedRemaining);
  const pickedNonApproved = nonApproved.slice(0, targetNonApproved + extraNonApproved);

  return [...pickedApproved, ...pickedNonApproved].slice(0, limit);
}

export async function sampleAriPastReviews(
  adapter: AriAdapter,
  opts: {
    programs: readonly string[];
    limit: number;
    mineOnly: boolean;
    reviewerSlackId?: string | null;
    onProgress?: (message: string) => void;
  },
): Promise<SampledPastReview[]> {
  if (opts.programs.length === 0 || opts.limit <= 0) return [];

  const me = await adapter.getCurrentUser().catch(() => null);
  const targetSlackId = opts.reviewerSlackId ?? me?.slackId ?? null;
  const targetName = me?.name?.trim().toLowerCase() ?? null;

  interface Candidate {
    program: string;
    id: string;
    title: string;
    status: "approved" | "changes" | "rejected";
  }

  const approvedCandidates: Candidate[] = [];
  const nonApprovedCandidates: Candidate[] = [];
  const seenIds = new Set<string>();
  const maxPagesPerProgram = 15;

  for (const program of opts.programs) {
    opts.onProgress?.(`Scanning reviewed Ari submissions in ${program}...`);
    for (let page = 1; page <= maxPagesPerProgram; page++) {
      let reviewed;
      try {
        reviewed = await adapter.getReviewed(program, {
          page,
          decisions: ["approved", "changes", "rejected"],
        });
      } catch {
        break;
      }
      if (reviewed.rows.length === 0) break;

      for (const row of reviewed.rows) {
        if (row.status === "reverted") continue;
        const key = `${program}:${row.id}`;
        if (seenIds.has(key)) continue;

        if (opts.mineOnly) {
          const slackMatch = Boolean(targetSlackId && row.reviewerSlackId === targetSlackId);
          const nameMatch = Boolean(
            targetName && row.reviewerName.trim().toLowerCase() === targetName,
          );
          if (!slackMatch && !nameMatch) continue;
        }

        seenIds.add(key);
        const candidate: Candidate = {
          program,
          id: row.id,
          title: row.title,
          status: row.status,
        };
        if (row.status === "approved") approvedCandidates.push(candidate);
        else nonApprovedCandidates.push(candidate);
      }

      if (
        approvedCandidates.length + nonApprovedCandidates.length >=
        opts.limit * 2
      ) {
        break;
      }
    }
  }

  const selected = pickBalanced(approvedCandidates, nonApprovedCandidates, opts.limit);
  opts.onProgress?.(`Fetching ${selected.length} Ari review detail(s)...`);

  const fetched = await mapWithConcurrency(selected, 4, async (cand) => {
    try {
      const proj = await adapter.getProject(cand.program, cand.id);
      const rec = proj.recorded;
      if (!rec) return null;
      if (opts.mineOnly && !rec.madeByViewer) return null;

      const sample: SampledPastReview = {
        source: "ari",
        id: `${cand.program}/${cand.id}`,
        projectTitle: proj.ship.title,
        decision: rec.decision,
        approvedHours: Math.round((rec.approvedSeconds / 3600) * 100) / 100,
        trackedHours: Math.round((proj.hours.hackatimeSeconds / 3600) * 100) / 100,
        justification: rec.audit.trim(),
        technicalFeatures: rec.technicalFeatures.trim() || null,
        makerNote: rec.note.trim(),
        deflationReason: rec.deflationReason.trim() || null,
        reviewedAt: rec.decidedAt,
      };
      if (!sample.justification && !sample.makerNote && !sample.technicalFeatures) {
        return null;
      }
      return sample;
    } catch {
      return null;
    }
  });

  return fetched.filter((x): x is SampledPastReview => x !== null);
}

export async function sampleHorizonsPastReviews(
  adapter: HorizonsAdapter,
  opts: {
    limit: number;
    mineOnly: boolean;
    onProgress?: (message: string) => void;
  },
): Promise<SampledPastReview[]> {
  if (opts.limit <= 0) return [];

  opts.onProgress?.("Loading past Horizons reviews...");
  const past = await adapter.getPastReviews();
  const mineId = String(past.currentReviewerId);

  const filtered = opts.mineOnly
    ? past.reviews.filter((r) => String(r.reviewerId ?? "") === mineId)
    : past.reviews;

  const approvedRows = filtered.filter(
    (r) => r.reviewPassed === true || r.approvalStatus === "approved",
  );
  const rejectedRows = filtered.filter(
    (r) => r.reviewPassed === false || r.approvalStatus === "rejected",
  );

  const selected = pickBalanced(approvedRows, rejectedRows, opts.limit);
  opts.onProgress?.(`Fetching ${selected.length} Horizons review detail(s)...`);

  const fetched = await mapWithConcurrency(selected, 4, async (row) => {
    try {
      const detail = await adapter.getSubmissionDetail(row.submissionId);
      const isApproved =
        detail.reviewPassed === true ||
        (detail.reviewPassed === null && detail.approvalStatus === "approved");
      const sample: SampledPastReview = {
        source: "horizons",
        id: String(detail.submissionId),
        projectTitle: detail.project.projectTitle,
        decision: isApproved ? "approved" : "rejected",
        approvedHours: detail.approvedHours ?? null,
        trackedHours: detail.hackatimeHours ?? null,
        justification: (detail.reviewerAnalysis ?? "").trim(),
        // Horizons does not have technical features.
        technicalFeatures: null,
        makerNote: (detail.userFeedback ?? "").trim(),
        deflationReason: null,
        reviewedAt: detail.reviewedAt ?? row.reviewedAt ?? null,
      };
      if (!sample.justification && !sample.makerNote) {
        return null;
      }
      return sample;
    } catch {
      return null;
    }
  });

  return fetched.filter((x): x is SampledPastReview => x !== null);
}

function countWords(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).length;
}

function avgWords(texts: readonly string[]): number | undefined {
  const nonEmpty = texts.map((t) => countWords(t)).filter((n) => n > 0);
  if (nonEmpty.length === 0) return undefined;
  const total = nonEmpty.reduce((acc, n) => acc + n, 0);
  return Math.round((total / nonEmpty.length) * 10) / 10;
}

export function computeSampleStats(samples: readonly SampledPastReview[]): StyleSampleStats {
  const ariCount = samples.filter((s) => s.source === "ari").length;
  const horizonsCount = samples.filter((s) => s.source === "horizons").length;
  const approvedCount = samples.filter((s) => s.decision === "approved").length;
  const changesCount = samples.filter((s) => s.decision === "changes").length;
  const rejectedCount = samples.filter((s) => s.decision === "rejected").length;

  const avgJustificationWords = avgWords(samples.map((s) => s.justification));
  const avgTechFeaturesWords = avgWords(
    samples
      .filter((s) => s.source === "ari" && s.technicalFeatures)
      .map((s) => s.technicalFeatures!),
  );
  const avgMakerNoteWords = avgWords(
    samples.filter((s) => s.decision === "approved").map((s) => s.makerNote),
  );
  const avgRejectMessageWords = avgWords(
    samples.filter((s) => s.decision !== "approved").map((s) => s.makerNote),
  );

  return {
    ariCount,
    horizonsCount,
    totalCount: samples.length,
    approvedCount,
    changesCount,
    rejectedCount,
    ...(avgJustificationWords !== undefined ? { avgJustificationWords } : {}),
    ...(avgTechFeaturesWords !== undefined ? { avgTechFeaturesWords } : {}),
    ...(avgMakerNoteWords !== undefined ? { avgMakerNoteWords } : {}),
    ...(avgRejectMessageWords !== undefined ? { avgRejectMessageWords } : {}),
  };
}
