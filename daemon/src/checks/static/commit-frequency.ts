import type { CheckEvidence } from "@ash/shared";
import { defineCheck, type RepoHandle } from "../types";

const GREAT_SEC = 3600; // <= 1h per commit is amazing
const ACCEPTABLE_SEC = 7200; // <= 2h per commit is acceptable
const LOW_CHURN_CHECK_MIN_SEC = 3600; // only evaluate churn/hr on commits > 1h
const LOW_LINES_PER_HOUR = 30;
const MAX_GIT_FALLBACK_COMMITS = 30;

const ART_ASSET_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".svg",
  ".ico",
  ".bmp",
  ".tga",
  ".psd",
  ".aseprite",
  ".ase",
  ".xcf",
  ".blend",
  ".fbx",
  ".obj",
  ".glb",
  ".gltf",
  ".wav",
  ".mp3",
  ".ogg",
  ".flac",
  ".mp4",
  ".webm",
  ".mov",
]);

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

function isAssetFile(filePath: string): boolean {
  const dot = filePath.lastIndexOf(".");
  if (dot === -1) return false;
  return ART_ASSET_EXTENSIONS.has(filePath.slice(dot).toLowerCase());
}

interface CommitChurn {
  additions: number;
  deletions: number;
  assetFiles: number;
  source: "ari" | "git";
}

async function measureCommitChurnFromGit(
  repo: RepoHandle,
  hash: string,
  signal: AbortSignal,
): Promise<CommitChurn | null> {
  const res = await repo.git(["show", "--numstat", "--format=", hash], {
    signal,
    throwOnError: false,
  });
  if (res.exitCode !== 0) {
    return null;
  }

  let additions = 0;
  let deletions = 0;
  let assetFiles = 0;

  for (const line of res.stdout.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("\t");
    if (parts.length < 3) continue;
    const [addRaw, delRaw, filePath] = parts;
    if (filePath && isAssetFile(filePath)) {
      assetFiles += 1;
    }
    if (addRaw !== "-" && addRaw !== undefined) {
      const n = Number.parseInt(addRaw, 10);
      if (Number.isFinite(n)) additions += n;
    }
    if (delRaw !== "-" && delRaw !== undefined) {
      const n = Number.parseInt(delRaw, 10);
      if (Number.isFinite(n)) deletions += n;
    }
  }

  return { additions, deletions, assetFiles, source: "git" };
}

export const commitFrequencyCheck = defineCheck({
  id: "commit-frequency",
  title: "Commit frequency & content ratio",
  description:
    "Evaluates Ari's per-commit coding time (<=1h amazing, <=2h acceptable, >2h concerning), untracked post-commit time, and lines-changed-to-time ratio.",
  tier: "static",
  severity: "warning",
  async run({ project, repo, signal }) {
    const commits = project.evidence.commits;
    const totalHackatimeSec = project.hours.hackatimeSeconds;
    const afterLastCommitSec = project.hours.afterLastCommitSeconds;
    const evidence: CheckEvidence[] = [
      { type: "metric", label: "commitCount", value: String(commits.length) },
      { type: "metric", label: "hackatimeSeconds", value: String(totalHackatimeSec) },
      { type: "metric", label: "afterLastCommitSeconds", value: String(afterLastCommitSec) },
    ];

    if (commits.length === 0) {
      if (totalHackatimeSec > 0) {
        return {
          status: "warn",
          summary: `0 commits recorded for ${formatDuration(totalHackatimeSec)} of Hackatime (afterLastCommit: ${formatDuration(afterLastCommitSec)}).`,
          evidence,
        };
      }
      return {
        status: "skip",
        summary: "No commits or Hackatime time recorded.",
        evidence,
      };
    }

    let greatCount = 0;
    let acceptableCount = 0;
    let concerningCount = 0;
    let totalCommitSec = 0;
    let gitLookups = 0;

    const concerningCommits: string[] = [];
    const lowChurnCommits: string[] = [];

    for (const commit of commits) {
      const secs = Math.max(0, commit.codingSeconds);
      totalCommitSec += secs;

      if (secs <= GREAT_SEC) {
        greatCount += 1;
      } else if (secs <= ACCEPTABLE_SEC) {
        acceptableCount += 1;
      } else {
        concerningCount += 1;
        concerningCommits.push(
          `${commit.hash.slice(0, 7)} (${formatDuration(secs)}): ${commit.message.slice(0, 60)}`,
        );
      }

      if (secs > LOW_CHURN_CHECK_MIN_SEC) {
        let churn: CommitChurn | null = null;
        if (commit.additions > 0 || commit.deletions > 0) {
          churn = {
            additions: commit.additions,
            deletions: commit.deletions,
            assetFiles: 0,
            source: "ari",
          };
        } else if (repo && gitLookups < MAX_GIT_FALLBACK_COMMITS) {
          gitLookups += 1;
          churn = await measureCommitChurnFromGit(repo, commit.hash, signal);
        }

        if (churn) {
          const totalLines = churn.additions + churn.deletions;
          const hours = secs / 3600;
          const linesPerHour = hours > 0 ? totalLines / hours : totalLines;
          if (linesPerHour < LOW_LINES_PER_HOUR) {
            const artTag = churn.assetFiles > 0 ? ` [${churn.assetFiles} asset file(s)]` : "";
            lowChurnCommits.push(
              `${commit.hash.slice(0, 7)} (${formatDuration(secs)}, +${churn.additions}/-${churn.deletions} lines = ${Math.round(linesPerHour)}/h${artTag})`,
            );
          }
        }
      }
    }

    const avgPerCommitSec =
      commits.length > 0 ? Math.round((totalCommitSec || totalHackatimeSec) / commits.length) : 0;
    const avgOverallSec =
      commits.length > 0 ? Math.round(totalHackatimeSec / commits.length) : 0;

    evidence.push(
      { type: "metric", label: "commits<=1h", value: String(greatCount) },
      { type: "metric", label: "commits1hTo2h", value: String(acceptableCount) },
      { type: "metric", label: "commits>2h", value: String(concerningCount) },
      { type: "metric", label: "avgSecondsPerCommit", value: String(avgPerCommitSec) },
      { type: "metric", label: "avgOverallHackatimePerCommit", value: String(avgOverallSec) },
    );

    if (concerningCommits.length > 0) {
      for (const item of concerningCommits.slice(0, 8)) {
        evidence.push({ type: "text", label: "commit>2h", value: item });
      }
    }
    if (lowChurnCommits.length > 0) {
      for (const item of lowChurnCommits.slice(0, 8)) {
        evidence.push({ type: "text", label: "low-churn-commit", value: item });
      }
    }

    const issues: string[] = [];
    if (concerningCount > 0) {
      issues.push(`${concerningCount} commit(s) > 2h`);
    }
    if (afterLastCommitSec > ACCEPTABLE_SEC) {
      issues.push(`${formatDuration(afterLastCommitSec)} after last commit`);
    }
    if (avgOverallSec > ACCEPTABLE_SEC) {
      issues.push(`avg ${formatDuration(avgOverallSec)}/commit`);
    }
    if (lowChurnCommits.length > 0) {
      issues.push(`${lowChurnCommits.length} low-content-ratio commit(s)`);
    }

    if (issues.length > 0) {
      return {
        status: "warn",
        summary: `Commit frequency/content warning: ${issues.join(", ")}. Weigh against art/asset effort and overall project quality before deflating.`,
        evidence,
      };
    }

    const tierLabel = avgOverallSec <= GREAT_SEC ? "amazing (<=1h/commit)" : "acceptable (<=2h/commit)";
    return {
      status: "pass",
      summary: `${commits.length} commit(s), avg ${formatDuration(avgOverallSec)}/commit — ${tierLabel}.`,
      evidence,
    };
  },
});
