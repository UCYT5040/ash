import type { CheckEvidence } from "@ash/shared";
import { defineCheck } from "../types";

export const newCommitsCheck = defineCheck({
  id: "new-commits",
  title: "New commits",
  description:
    "Checks the number of commits in Ari's submission evidence (and since the most recent past review, when present).",
  tier: "static",
  severity: "info",
  run({ project }) {
    const commits = project.evidence.commits;
    const totalCount = commits.length;

    const evidence: CheckEvidence[] = [
      { type: "metric", label: "totalCommits", value: String(totalCount) },
    ];

    if (totalCount === 0) {
      return {
        status: "warn",
        summary: "Ari submission has 0 commits.",
        evidence,
      };
    }

    // If there are past reviews on this project, count commits newer than the most recent review.
    let latestReviewMs: number | null = null;
    for (const review of project.pastReviews) {
      const ts = Date.parse(review.createdAt);
      if (Number.isFinite(ts) && (latestReviewMs === null || ts > latestReviewMs)) {
        latestReviewMs = ts;
      }
    }

    if (latestReviewMs !== null) {
      const newCount = commits.filter((c) => {
        const ts = Date.parse(c.committedAt);
        return Number.isFinite(ts) && ts > latestReviewMs!;
      }).length;

      evidence.push(
        { type: "metric", label: "newCommitsSinceLastReview", value: String(newCount) },
        { type: "text", label: "since", value: new Date(latestReviewMs).toISOString() },
      );

      if (newCount === 0) {
        return {
          status: "warn",
          summary: `0 new commits since the last review (${totalCount} total on submission).`,
          evidence,
        };
      }

      return {
        status: "pass",
        summary: `${newCount} new commit(s) since the last review (${totalCount} total on submission).`,
        evidence,
      };
    }

    if (project.update !== null) {
      evidence.push({
        type: "text",
        label: "note",
        value:
          "Submission is an update with no pastReviews cutoff timestamp in Ari; reporting total evidence.commits.",
      });
    }

    return {
      status: "pass",
      summary: `Ari submission has ${totalCount} commit(s).`,
      evidence,
    };
  },
});
