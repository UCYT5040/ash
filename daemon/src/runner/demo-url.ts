import path from "node:path";

const DISALLOWED_WEB_HOST_RULES: ReadonlyArray<{
  label: string;
  match: (host: string, pathname: string) => boolean;
}> = [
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
  {
    label: "Hosted notebook (Google Colab)",
    match: (host) => host === "colab.research.google.com",
  },
  {
    label: "Hosted notebook (MyBinder)",
    match: (host) => host === "mybinder.org" || host.endsWith(".mybinder.org"),
  },
  {
    label: "Hosted notebook (Deepnote)",
    match: (host) => host === "deepnote.com" || host.endsWith(".deepnote.com"),
  },
  {
    label: "Hosted notebook (Kaggle Code)",
    match: (host, pathname) =>
      (host === "kaggle.com" || host === "www.kaggle.com") && /^\/code(\/|$)/i.test(pathname),
  },
  {
    label: "Hosted notebook (Jupyter Try)",
    match: (host, pathname) =>
      (host === "jupyter.org" || host === "www.jupyter.org") &&
      /^\/try(?:-jupyter)?(\/|$)/i.test(pathname),
  },
  {
    label: "Competitive programming site (LeetCode)",
    match: (host) => host === "leetcode.com" || host.endsWith(".leetcode.com"),
  },
  {
    label: "Competitive programming site (HackerRank)",
    match: (host) => host === "hackerrank.com" || host.endsWith(".hackerrank.com"),
  },
  {
    label: "Competitive programming site (Codeforces)",
    match: (host) => host === "codeforces.com" || host.endsWith(".codeforces.com"),
  },
  {
    label: "Competitive programming site (Codewars)",
    match: (host) => host === "codewars.com" || host.endsWith(".codewars.com"),
  },
  {
    label: "Competitive programming site (AtCoder)",
    match: (host) => host === "atcoder.jp" || host.endsWith(".atcoder.jp"),
  },
  {
    label: "Competitive programming site (Exercism)",
    match: (host) => host === "exercism.org" || host.endsWith(".exercism.org"),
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

const ALLOWED_VIDEO_EXTENSIONS = new Set([".mp4", ".webm"]);

const VIDEO_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "m.youtube.com",
  "youtu.be",
  "vimeo.com",
  "player.vimeo.com",
  "loom.com",
  "www.loom.com",
]);

const BINARY_EXTENSIONS = new Set([
  ".exe",
  ".msi",
  ".dmg",
  ".pkg",
  ".appimage",
  ".deb",
  ".rpm",
  ".apk",
  ".zip",
  ".tar",
  ".gz",
]);

const REPO_HOSTS = new Set(["github.com", "gitlab.com", "codeberg.org"]);

export interface DisallowedUrlIssue {
  reason: string;
}

export interface CheckDemoUrlOptions {
  repoUrl?: string;
}

export function isReleasePath(pathname: string): boolean {
  return /\/(?:-\/)?releases(\/|$)/i.test(pathname);
}

export function isVideoDemoUrl(rawUrl: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  const ext = path.posix.extname(parsed.pathname).toLowerCase();
  return VIDEO_HOSTS.has(host) || (ext.length > 0 && ALLOWED_VIDEO_EXTENSIONS.has(ext));
}

export interface ParsedGitHubReleaseUrl {
  owner: string;
  repo: string;
  tag: string | null;
}

export function parseGitHubReleaseUrl(rawUrl: string): ParsedGitHubReleaseUrl | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "github.com" && host !== "www.github.com") {
    return null;
  }
  const parts = parsed.pathname.split("/").filter(Boolean);
  if (parts.length < 3 || parts[2]?.toLowerCase() !== "releases") {
    return null;
  }
  const owner = parts[0]!;
  const repo = parts[1]!.replace(/\.git$/i, "");
  if (!owner || !repo) return null;

  if (parts[3]?.toLowerCase() === "tag" && parts[4]) {
    let tag = parts[4];
    try {
      tag = decodeURIComponent(tag);
    } catch {
      // Keep raw segment if percent-decoding fails.
    }
    return { owner, repo, tag };
  }
  return { owner, repo, tag: null };
}

export function isRepoOriginDemoUrl(rawDemoUrl: string, repoUrl?: string): boolean {
  let demo: URL;
  try {
    demo = new URL(rawDemoUrl.trim());
  } catch {
    return false;
  }

  if (isReleasePath(demo.pathname)) {
    return false;
  }

  const demoHost = demo.hostname.toLowerCase();
  if (REPO_HOSTS.has(demoHost)) {
    return true;
  }

  if (repoUrl?.trim()) {
    try {
      const repo = new URL(repoUrl.trim());
      if (demo.origin.toLowerCase() === repo.origin.toLowerCase()) {
        return true;
      }
    } catch {
      // Ignore malformed repoUrl.
    }
  }

  return false;
}

export function checkDisallowedDemoUrl(
  rawUrl: string,
  options: CheckDemoUrlOptions = {},
): DisallowedUrlIssue | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { reason: "Invalid URL format" };
  }

  const host = parsed.hostname.toLowerCase();

  for (const rule of DISALLOWED_WEB_HOST_RULES) {
    if (rule.match(host, parsed.pathname)) {
      return { reason: `Disallowed web demo host: ${rule.label}` };
    }
  }

  for (const rule of DISALLOWED_VIDEO_HOST_RULES) {
    if (rule.match(host)) {
      return { reason: `Disallowed demo video host: ${rule.label}` };
    }
  }

  const ext = path.posix.extname(parsed.pathname).toLowerCase();
  if (ext && DISALLOWED_VIDEO_EXTENSIONS.has(ext)) {
    return {
      reason: `Disallowed/uncommon video format (${ext}); use a standard web format like .mp4 or .webm`,
    };
  }

  if (options.repoUrl !== undefined && isRepoOriginDemoUrl(parsed.toString(), options.repoUrl)) {
    return {
      reason: `Demo URL points to repository host (${host}) instead of a hosted deployment (e.g. GitHub Pages or Vercel)`,
    };
  }

  return null;
}

export type RegistryKind = "pypi" | "npm" | "crates" | "go";

export type DemoUrlClassification =
  | { kind: "invalid"; reason: string }
  | { kind: "disallowed"; reason: string }
  | { kind: "registry"; registry: RegistryKind; packageName: string | null; url: string }
  | { kind: "github-release"; url: string; isWindowsExe: boolean }
  | { kind: "binary"; url: string; ext: string; isWindowsExe: boolean }
  | { kind: "video"; url: string }
  | { kind: "web"; url: string };

function extractRegistryPackage(registry: RegistryKind, pathname: string): string | null {
  const parts = pathname.split("/").filter(Boolean);
  if (registry === "pypi" && parts[0] === "project" && parts[1]) {
    return parts[1];
  }
  if (registry === "npm" && parts[0] === "package") {
    if (parts[1]?.startsWith("@") && parts[2]) {
      return `${parts[1]}/${parts[2]}`;
    }
    if (parts[1]) {
      return parts[1];
    }
  }
  if (registry === "crates" && parts[0] === "crates" && parts[1]) {
    return parts[1];
  }
  if (registry === "go" && parts.length > 0) {
    return parts.join("/");
  }
  return null;
}

export function classifyDemoUrl(
  rawUrl: string,
  options: CheckDemoUrlOptions = {},
): DemoUrlClassification {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { kind: "invalid", reason: "Invalid URL format" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { kind: "invalid", reason: `Unsupported protocol "${parsed.protocol}"` };
  }

  const disallowed = checkDisallowedDemoUrl(parsed.toString(), options);
  if (disallowed) {
    return { kind: "disallowed", reason: disallowed.reason };
  }

  const host = parsed.hostname.toLowerCase();
  const ext = path.posix.extname(parsed.pathname).toLowerCase();
  const normalizedUrl = parsed.toString();

  if (host === "pypi.org" || host.endsWith(".pypi.org")) {
    return {
      kind: "registry",
      registry: "pypi",
      packageName: extractRegistryPackage("pypi", parsed.pathname),
      url: normalizedUrl,
    };
  }
  if (host === "npmjs.com" || host === "www.npmjs.com") {
    return {
      kind: "registry",
      registry: "npm",
      packageName: extractRegistryPackage("npm", parsed.pathname),
      url: normalizedUrl,
    };
  }
  if (host === "crates.io" || host.endsWith(".crates.io")) {
    return {
      kind: "registry",
      registry: "crates",
      packageName: extractRegistryPackage("crates", parsed.pathname),
      url: normalizedUrl,
    };
  }
  if (host === "pkg.go.dev") {
    return {
      kind: "registry",
      registry: "go",
      packageName: extractRegistryPackage("go", parsed.pathname),
      url: normalizedUrl,
    };
  }

  if (isReleasePath(parsed.pathname) && (host === "github.com" || host === "gitlab.com" || host === "codeberg.org")) {
    return {
      kind: "github-release",
      url: normalizedUrl,
      isWindowsExe: ext === ".exe" || ext === ".msi",
    };
  }

  if (VIDEO_HOSTS.has(host) || ALLOWED_VIDEO_EXTENSIONS.has(ext)) {
    return { kind: "video", url: normalizedUrl };
  }

  if (ext && BINARY_EXTENSIONS.has(ext)) {
    return {
      kind: "binary",
      url: normalizedUrl,
      ext,
      isWindowsExe: ext === ".exe" || ext === ".msi",
    };
  }

  return { kind: "web", url: normalizedUrl };
}
