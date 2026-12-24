import { createHash } from "node:crypto";
import type { AriProject } from "@ash/shared";
import type { DecisionProvider } from "../config/store";

export const AUDIT_FINGERPRINT_VERSION = 2;

export interface AuditFingerprintInput {
  programSlug: string;
  project: AriProject;
  commitSha: string;
  checkIds: readonly string[];
  decisions?: { provider: DecisionProvider; model: string } | null;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(obj[key])}`).join(",")}}`;
}

function getLatestReviewId(project: AriProject): string | null {
  let latestId: string | null = null;
  let latestTs = -Infinity;
  for (const review of project.pastReviews) {
    const ts = Date.parse(review.createdAt);
    if (Number.isFinite(ts) && ts >= latestTs) {
      latestTs = ts;
      latestId = review.reviewId;
    }
  }
  return latestId;
}

export function computeAuditFingerprint(input: AuditFingerprintInput): string {
  const { project } = input;
  const clipUrls = project.evidence.clips
    .map((clip) => clip.url?.trim() ?? "")
    .filter((url) => url.length > 0)
    .sort();

  const makers = project.makers
    .map((m) => `${m.email.trim().toLowerCase()}|${m.name.trim().toLowerCase()}`)
    .sort();

  const authors = project.authors
    .map((a) => `${a.email.trim().toLowerCase()}|${a.name.trim().toLowerCase()}`)
    .sort();

  const collaborators = (project.collaborators ?? [])
    .map((c) => c.name.trim().toLowerCase())
    .sort();

  const payload = {
    v: AUDIT_FINGERPRINT_VERSION,
    programSlug: input.programSlug,
    ship: {
      id: project.ship.id,
      version: project.ship.version,
      ingestVersion: project.ship.ingestVersion,
      repoUrl: project.ship.repoUrl,
      demoUrl: project.ship.demoUrl ?? null,
      thumbnailUrl: project.ship.thumbnailUrl ?? null,
      title: project.ship.title,
      description: project.ship.description ?? null,
      track: project.ship.track,
    },
    snapshotVersion: project.snapshot.version,
    commitSha: input.commitSha,
    clipUrls,
    makers,
    authors,
    collaborators,
    latestReviewId: getLatestReviewId(project),
    checkIds: [...new Set(input.checkIds)].sort(),
    decisions: input.decisions
      ? { provider: input.decisions.provider, model: input.decisions.model }
      : null,
  };

  return createHash("sha256").update(stableStringify(payload)).digest("hex");
}
