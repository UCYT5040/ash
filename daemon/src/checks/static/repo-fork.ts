import type { CheckEvidence } from "@ash/shared";
import { defineCheck } from "../types";
import { parseGitHubOwnerRepo } from "./common/authors";

interface GitHubRepoResponse {
  fork?: unknown;
  parent?: { full_name?: unknown; html_url?: unknown };
  source?: { full_name?: unknown; html_url?: unknown };
}

export const repoForkCheck = defineCheck({
  id: "repo-fork",
  title: "Repository is not a fork",
  description: "Checks via the GitHub API whether the submitted repository is a fork.",
  tier: "static",
  severity: "info",
  async run({ project, signal }) {
    const gh = parseGitHubOwnerRepo(project.ship.repoUrl);
    if (!gh) {
      return {
        status: "skip",
        summary: "Fork detection is currently supported for GitHub repositories only.",
      };
    }

    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "ash-cli/0.0.0 (+https://github.com/UCYT5040/ASH)",
    };
    const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const apiUrl = `https://api.github.com/repos/${encodeURIComponent(gh.owner)}/${encodeURIComponent(gh.repo)}`;
    const res = await fetch(apiUrl, { headers, signal });

    if (res.status === 403 || res.status === 429) {
      return {
        status: "skip",
        summary: `GitHub API rate limit reached (HTTP ${res.status}); set GITHUB_TOKEN to raise limits.`,
      };
    }

    if (!res.ok) {
      return {
        status: "skip",
        summary: `Could not query GitHub repo metadata (HTTP ${res.status}).`,
      };
    }

    const data = (await res.json()) as GitHubRepoResponse;
    if (data.fork === true) {
      const parentName =
        typeof data.parent?.full_name === "string" ? data.parent.full_name : null;
      const evidence: CheckEvidence[] = [
        { type: "text", label: "repo", value: `${gh.owner}/${gh.repo}` },
      ];
      if (parentName) {
        evidence.push({ type: "text", label: "parent", value: parentName });
      }
      return {
        status: "warn",
        summary: parentName
          ? `Repository is a fork of ${parentName}.`
          : "Repository is a fork.",
        evidence,
      };
    }

    return {
      status: "pass",
      summary: "Repository is not a fork.",
      evidence: [{ type: "text", label: "repo", value: `${gh.owner}/${gh.repo}` }],
    };
  },
});
