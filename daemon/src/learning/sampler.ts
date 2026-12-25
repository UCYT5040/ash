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

function isSystemReviewer(name: string | null | undefined): boolean {
  return (name ?? "").trim().toLowerCase() === "system";
}

function interleave<T>(first: readonly T[], second: readonly T[]): T[] {
  const out: T[] = [];
  const maxLen = Math.max(first.length, second.length);
  for (let i = 0; i < maxLen; i++) {
    if (i < first.length) out.push(first[i]!);
    if (i < second.length) out.push(second[i]!);
  }
  return out;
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

  const targetNonApproved = Math.max(1, Math.round(opts.limit * 0.35));
  const targetApproved = opts.limit - targetNonApproved;
  const approvedCap = Math.max(targetApproved * 2, opts.limit);
  const nonApprovedBucketCap = Math.max(targetNonApproved * 2, 10);

  const approvedCandidates: Candidate[] = [];
  const changesCandidates: Candidate[] = [];
  const rejectedCandidates: Candidate[] = [];
  const seenIds = new Set<string>();
  const maxPagesPerProgram = 15;

  const buckets: Array<{
    decision: "approved" | "changes" | "rejected";
    target: Candidate[];
    cap: number;
  }> = [
    { decision: "approved", target: approvedCandidates, cap: approvedCap },
    { decision: "changes", target: changesCandidates, cap: nonApprovedBucketCap },
    { decision: "rejected", target: rejectedCandidates, cap: nonApprovedBucketCap },
  ];

  for (const program of opts.programs) {
    for (const bucket of buckets) {
      if (bucket.target.length >= bucket.cap) continue;
      opts.onProgress?.(`Scanning reviewed Ari ${bucket.decision} submissions in ${program}...`);
      for (let page = 1; page <= maxPagesPerProgram; page++) {
        let reviewed;
        try {
          reviewed = await adapter.getReviewed(program, {
            page,
            decisions: [bucket.decision],
          });
        } catch {
          break;
        }
        if (reviewed.rows.length === 0) break;

        for (const row of reviewed.rows) {
          if (row.status === "reverted") continue;
          if (isSystemReviewer(row.reviewerName)) continue;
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
          bucket.target.push({
            program,
            id: row.id,
            title: row.title,
            status: row.status,
          });
        }

        if (bucket.target.length >= bucket.cap) {
          break;
        }
      }
    }
  }

  const nonApprovedCandidates = interleave(rejectedCandidates, changesCandidates);
  const selected = pickBalanced(approvedCandidates, nonApprovedCandidates, opts.limit);
  opts.onProgress?.(`Fetching ${selected.length} Ari review detail(s)...`);

  const fetchedGroups = await mapWithConcurrency(selected, 4, async (cand) => {
    const recordedSamples: SampledPastReview[] = [];
    const pastSamples: SampledPastReview[] = [];
    try {
      const proj = await adapter.getProject(cand.program, cand.id);
      const rec = proj.recorded;
      if (rec && !isSystemReviewer(rec.reviewerName) && (!opts.mineOnly || rec.madeByViewer)) {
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
        if (sample.justification || sample.makerNote || sample.technicalFeatures) {
          recordedSamples.push(sample);
        }
      }

      // Also harvest earlier changes/rejected verdicts from pastReviews on resubmitted ships.
      for (const pr of proj.pastReviews ?? []) {
        if (pr.decision !== "changes" && pr.decision !== "rejected") continue;
        if (isSystemReviewer(pr.reviewerName)) continue;
        if (rec && pr.reviewId === rec.reviewId) continue;

        if (opts.mineOnly) {
          const slackMatch = Boolean(targetSlackId && pr.reviewerSlackId === targetSlackId);
          const nameMatch = Boolean(
            targetName && pr.reviewerName.trim().toLowerCase() === targetName,
          );
          if (!slackMatch && !nameMatch) continue;
        }

        const sample: SampledPastReview = {
          source: "ari",
          id: `${cand.program}/${cand.id}#${pr.reviewId}`,
          projectTitle: proj.ship.title,
          decision: pr.decision,
          approvedHours:
            pr.approvedSeconds != null ? Math.round((pr.approvedSeconds / 3600) * 100) / 100 : null,
          trackedHours: Math.round((proj.hours.hackatimeSeconds / 3600) * 100) / 100,
          justification: (pr.audit ?? "").trim(),
          technicalFeatures: null,
          makerNote: (pr.note ?? "").trim(),
          deflationReason: null,
          reviewedAt: pr.createdAt,
        };
        if (sample.justification || sample.makerNote) {
          pastSamples.push(sample);
        }
      }
    } catch {
      // Ignore individual project fetch errors.
    }
    return { recordedSamples, pastSamples };
  });

  const seenSampleIds = new Set<string>();
  const seenPastReviewIds = new Set<string>();
  const approvedSamples: SampledPastReview[] = [];
  const recordedNonApprovedSamples: SampledPastReview[] = [];
  const pastNonApprovedSamples: SampledPastReview[] = [];

  for (const group of fetchedGroups) {
    for (const s of group.recordedSamples) {
      if (seenSampleIds.has(s.id)) continue;
      seenSampleIds.add(s.id);
      if (s.decision === "approved") approvedSamples.push(s);
      else recordedNonApprovedSamples.push(s);
    }
  }
  for (const group of fetchedGroups) {
    for (const s of group.pastSamples) {
      const reviewId = s.id.split("#")[1];
      if (reviewId && seenPastReviewIds.has(reviewId)) continue;
      if (seenSampleIds.has(s.id)) continue;
      if (reviewId) seenPastReviewIds.add(reviewId);
      seenSampleIds.add(s.id);
      pastNonApprovedSamples.push(s);
    }
  }

  return pickBalanced(
    approvedSamples,
    [...recordedNonApprovedSamples, ...pastNonApprovedSamples],
    opts.limit,
  );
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

  const approvedJustificationAvg = avgWords(
    samples.filter((s) => s.decision === "approved").map((s) => s.justification),
  );
  const avgJustificationWords =
    approvedJustificationAvg ?? avgWords(samples.map((s) => s.justification));
  const avgRejectionAuditWords = avgWords(
    samples.filter((s) => s.decision !== "approved").map((s) => s.justification),
  );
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
    ...(avgRejectionAuditWords !== undefined ? { avgRejectionAuditWords } : {}),
    ...(avgTechFeaturesWords !== undefined ? { avgTechFeaturesWords } : {}),
    ...(avgMakerNoteWords !== undefined ? { avgMakerNoteWords } : {}),
    ...(avgRejectMessageWords !== undefined ? { avgRejectMessageWords } : {}),
  };
}
