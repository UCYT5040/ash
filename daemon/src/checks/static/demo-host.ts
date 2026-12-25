import type { CheckEvidence } from "@ash/shared";
import {
  checkDisallowedDemoUrl,
  isReleasePath,
  isVideoDemoUrl,
  parseGitHubReleaseUrl,
} from "../../runner/demo-url";
import { defineCheck } from "../types";

interface UrlCheckIssue {
  source: string;
  url: string;
  reason: string;
}

const RELEASE_API_TIMEOUT_MS = 5_000;

async function fetchGitHubReleaseAssetsCount(
  owner: string,
  repo: string,
  tag: string | null,
  signal: AbortSignal,
): Promise<{ assetCount: number; tagName: string | null; htmlUrl: string | null } | null> {
  const headers: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "ash-cli/0.0.0 (+https://github.com/UCYT5040/ASH)",
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("GitHub API timeout")), RELEASE_API_TIMEOUT_MS);
  const onParentAbort = () => controller.abort(signal.reason);
  if (signal.aborted) {
    clearTimeout(timer);
    return null;
  }
  signal.addEventListener("abort", onParentAbort, { once: true });

  const fetchJson = async (url: string): Promise<unknown | null> => {
    try {
      const res = await fetch(url, { headers, signal: controller.signal });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  };

  try {
    const encodedOwner = encodeURIComponent(owner);
    const encodedRepo = encodeURIComponent(repo);
    let releaseObj: Record<string, unknown> | null = null;

    if (tag) {
      const data = await fetchJson(
        `https://api.github.com/repos/${encodedOwner}/${encodedRepo}/releases/tags/${encodeURIComponent(tag)}`,
      );
      if (data && typeof data === "object" && !Array.isArray(data)) {
        releaseObj = data as Record<string, unknown>;
      }
    } else {
      const latest = await fetchJson(
        `https://api.github.com/repos/${encodedOwner}/${encodedRepo}/releases/latest`,
      );
      if (latest && typeof latest === "object" && !Array.isArray(latest)) {
        releaseObj = latest as Record<string, unknown>;
      } else {
        const list = await fetchJson(
          `https://api.github.com/repos/${encodedOwner}/${encodedRepo}/releases?per_page=1`,
        );
        if (Array.isArray(list) && list.length > 0 && list[0] && typeof list[0] === "object") {
          releaseObj = list[0] as Record<string, unknown>;
        }
      }
    }

    if (!releaseObj || !Array.isArray(releaseObj.assets)) {
      return null;
    }

    return {
      assetCount: releaseObj.assets.length,
      tagName: typeof releaseObj.tag_name === "string" ? releaseObj.tag_name : tag,
      htmlUrl: typeof releaseObj.html_url === "string" ? releaseObj.html_url : null,
    };
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onParentAbort);
  }
}

export const demoHostCheck = defineCheck({
  id: "demo-host",
  title: "Demo host accepted",
  description:
    "Checks that demo URLs and video clip URLs do not use disallowed hosts (Streamlit, Render, hosted notebooks, coding challenge sites, Google Drive, repo hosts except /releases with uploaded assets) or proprietary/uncommon downloadable video formats, and warns on video-only demo URLs.",
  tier: "static",
  severity: "blocker",
  async run({ project, repo, signal }) {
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

    // Fail on source-code-only GitHub releases (0 uploaded assets). Silently ignore API errors/rate-limits/404s.
    if (demoUrl) {
      const parsedRelease = parseGitHubReleaseUrl(demoUrl);
      if (parsedRelease) {
        const releaseInfo = await fetchGitHubReleaseAssetsCount(
          parsedRelease.owner,
          parsedRelease.repo,
          parsedRelease.tag,
          signal,
        );
        if (releaseInfo && releaseInfo.assetCount === 0) {
          const tagLabel = releaseInfo.tagName ? ` (${releaseInfo.tagName})` : "";
          return {
            status: "fail",
            summary: `GitHub release${tagLabel} has 0 uploaded binary/package assets (source-code-only release). Upload a runnable build or host a playable demo.`,
            evidence: [
              { type: "link", label: "demoUrl", value: releaseInfo.htmlUrl ?? demoUrl },
              { type: "metric", label: "releaseAssets", value: "0" },
            ],
          };
        }
      }
    }

    // Warn when demoUrl itself is a video host or video file (acceptable only in special cases).
    if (demoUrl && isVideoDemoUrl(demoUrl)) {
      return {
        status: "warn",
        summary:
          "Demo URL is a video link rather than a playable/installable demo. Video-only demos are only allowed in special cases (e.g. mobile apps when store/APK isn't possible, custom hardware, or Roblox 16+).",
        evidence: [{ type: "link", label: "demoUrl", value: demoUrl }],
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
