import { sanitizeGitUrl } from "../repo";
import { defineCheck } from "../types";

export const repoUrlCheck = defineCheck({
  id: "repo-url",
  title: "Repository URL reachable",
  description: "Validates the submission's repository URL and confirms it can be cloned with git.",
  tier: "static",
  severity: "blocker",
  requires: ["repo"],
  run({ project, repo }) {
    const rawUrl = project.ship.repoUrl;
    let normalizedUrl: string;
    try {
      normalizedUrl = sanitizeGitUrl(rawUrl);
    } catch (err) {
      return {
        status: "fail",
        summary: err instanceof Error ? err.message : String(err),
        evidence: [{ type: "text", label: "repoUrl", value: rawUrl }],
      };
    }

    if (!repo) {
      return {
        status: "skip",
        summary: "Repository was not cloned.",
      };
    }

    if (!repo.commitSha) {
      return {
        status: "warn",
        summary: "Repository cloned, but HEAD has no commits.",
        evidence: [{ type: "link", label: "repoUrl", value: normalizedUrl }],
      };
    }

    return {
      status: "pass",
      summary: `Repository cloned at ${repo.commitSha.slice(0, 7)}.`,
      evidence: [
        { type: "link", label: "repoUrl", value: normalizedUrl },
        { type: "text", label: "commitSha", value: repo.commitSha },
      ],
    };
  },
});
