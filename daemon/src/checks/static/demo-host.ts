import type { CheckEvidence } from "@ash/shared";
import { checkDisallowedDemoUrl, isReleasePath } from "../../runner/demo-url";
import { defineCheck } from "../types";

interface UrlCheckIssue {
  source: string;
  url: string;
  reason: string;
}

export const demoHostCheck = defineCheck({
  id: "demo-host",
  title: "Demo host accepted",
  description:
    "Checks that demo URLs and video clip URLs do not use disallowed hosts (Streamlit, Render, Google Drive, repo hosts except /releases) or proprietary/uncommon downloadable video formats.",
  tier: "static",
  severity: "blocker",
  async run({ project, repo }) {
    const urls: Array<{ source: string; url: string; checkRepoOrigin: boolean }> = [];

    const demoUrl = project.ship.demoUrl?.trim();
    if (demoUrl) {
      urls.push({ source: "demoUrl", url: demoUrl, checkRepoOrigin: true });
    }

    for (const clip of project.evidence.clips) {
      if (clip.url && clip.url.trim().length > 0) {
        urls.push({ source: `clip:${clip.id}`, url: clip.url.trim(), checkRepoOrigin: false });
      }
    }

    if (urls.length === 0) {
      return {
        status: "skip",
        summary: "No demo URL or video clip URL provided.",
      };
    }

    const issues: UrlCheckIssue[] = [];
    for (const entry of urls) {
      const issue = checkDisallowedDemoUrl(
        entry.url,
        entry.checkRepoOrigin ? { repoUrl: project.ship.repoUrl } : {},
      );
      if (issue) {
        issues.push({ source: entry.source, url: entry.url, reason: issue.reason });
      }
    }

    if (issues.length > 0) {
      const evidence: CheckEvidence[] = issues.map((issue) => ({
        type: "link",
        label: issue.source,
        value: `${issue.url} (${issue.reason})`,
      }));
      return {
        status: "fail",
        summary: `Found ${issues.length} disallowed demo/video URL(s): ${issues[0]!.reason}.`,
        evidence,
      };
    }

    // Warn when a static site (root index.html) uses a /releases link instead of a hosted deployment.
    if (demoUrl && repo) {
      let demoIsRelease = false;
      try {
        demoIsRelease = isReleasePath(new URL(demoUrl).pathname);
      } catch {
        demoIsRelease = false;
      }
      if (demoIsRelease && (await repo.hasFile("index.html"))) {
        return {
          status: "warn",
          summary:
            "Demo URL points to /releases, but repository contains root index.html — static sites should usually be hosted (e.g. GitHub Pages or Vercel).",
          evidence: [
            { type: "link", label: "demoUrl", value: demoUrl },
            { type: "text", label: "file", value: "index.html" },
          ],
        };
      }
    }

    return {
      status: "pass",
      summary: `Checked ${urls.length} demo/video URL(s); all hosts and formats are allowed.`,
      evidence: urls.map((entry) => ({
        type: "link" as const,
        label: entry.source,
        value: entry.url,
      })),
    };
  },
});
