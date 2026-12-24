import path from "node:path";
import type { CheckEvidence } from "@ash/shared";
import { defineCheck } from "../types";

const DISALLOWED_WEB_HOST_RULES: ReadonlyArray<{ label: string; match: (host: string) => boolean }> = [
  {
    label: "Streamlit hosting (use another host; Streamlit itself is allowed)",
    match: (host) =>
      host === "share.streamlit.io" ||
      host.endsWith(".streamlit.app") ||
      host.endsWith(".streamlitapp.com"),
  },
  {
    label: "Render hosting",
    match: (host) => host === "onrender.com" || host.endsWith(".onrender.com"),
  },
];

const DISALLOWED_VIDEO_HOST_RULES: ReadonlyArray<{ label: string; match: (host: string) => boolean }> = [
  {
    label: "Google Drive",
    match: (host) =>
      host === "drive.google.com" ||
      host === "docs.google.com" ||
      host === "drive.usercontent.google.com",
  },
];

const DISALLOWED_VIDEO_EXTENSIONS = new Set([
  ".avi",
  ".wmv",
  ".flv",
  ".f4v",
  ".mkv",
  ".asf",
  ".rm",
  ".rmvb",
  ".vob",
  ".mpg",
  ".mpeg",
  ".m2ts",
  ".mts",
  ".3gp",
  ".3g2",
  ".mxf",
  ".divx",
  ".mov",
  ".m4v",
]);

interface UrlCheckIssue {
  source: string;
  url: string;
  reason: string;
}

function inspectUrl(source: string, rawUrl: string): UrlCheckIssue | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      source,
      url: rawUrl,
      reason: "Invalid URL format",
    };
  }

  const host = parsed.hostname.toLowerCase();

  for (const rule of DISALLOWED_WEB_HOST_RULES) {
    if (rule.match(host)) {
      return { source, url: rawUrl, reason: `Disallowed web demo host: ${rule.label}` };
    }
  }

  for (const rule of DISALLOWED_VIDEO_HOST_RULES) {
    if (rule.match(host)) {
      return { source, url: rawUrl, reason: `Disallowed demo video host: ${rule.label}` };
    }
  }

  const ext = path.posix.extname(parsed.pathname).toLowerCase();
  if (ext && DISALLOWED_VIDEO_EXTENSIONS.has(ext)) {
    return {
      source,
      url: rawUrl,
      reason: `Disallowed/uncommon video format (${ext}); use a standard web format like .mp4 or .webm`,
    };
  }

  return null;
}

export const demoHostCheck = defineCheck({
  id: "demo-host",
  title: "Demo host accepted",
  description:
    "Checks that demo URLs and video clip URLs do not use disallowed hosts (Streamlit, Render, Google Drive) or proprietary/uncommon downloadable video formats.",
  tier: "static",
  severity: "blocker",
  run({ project }) {
    const urls: Array<{ source: string; url: string }> = [];

    if (project.ship.demoUrl && project.ship.demoUrl.trim().length > 0) {
      urls.push({ source: "demoUrl", url: project.ship.demoUrl.trim() });
    }

    for (const clip of project.evidence.clips) {
      if (clip.url && clip.url.trim().length > 0) {
        urls.push({ source: `clip:${clip.id}`, url: clip.url.trim() });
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
      const issue = inspectUrl(entry.source, entry.url);
      if (issue) {
        issues.push(issue);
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
