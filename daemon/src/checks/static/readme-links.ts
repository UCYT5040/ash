import path from "node:path";
import type { CheckEvidence } from "@ash/shared";
import { defineCheck } from "../types";
import { loadReadme } from "./readme/load";

const MAX_EXTERNAL_URLS = 10;
const LINK_CONCURRENCY = 6;
const LINK_TIMEOUT_MS = 5000;

const SKIP_HOSTS = new Set(["localhost", "127.0.0.1", "0.0.0.0"]);

const BADGE_HOSTS = new Set([
  "img.shields.io",
  "badgen.net",
  "flat.badgen.net",
  "badge.fury.io",
  "codecov.io",
  "coveralls.io",
  "goreportcard.com",
  "forthebadge.com",
]);

function isBadgeUrl(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    return BADGE_HOSTS.has(host);
  } catch {
    return false;
  }
}

function stripFencedCodeBlocks(markdown: string): string {
  return markdown.replace(/```[\s\S]*?```|~~~[\s\S]*?~~~/g, "");
}

function stripInlineCode(markdown: string): string {
  return markdown.replace(/`[^`\n]*`/g, "");
}

function cleanUrl(raw: string): string {
  let url = raw.trim();
  // Strip wrapping angle brackets
  if (url.startsWith("<") && url.endsWith(">")) {
    url = url.slice(1, -1).trim();
  }
  // Strip trailing sentence punctuation that is not balanced
  while (/[.,;:!?]$/.test(url)) {
    url = url.slice(0, -1);
  }
  while (url.endsWith(")")) {
    const opens = (url.match(/\(/g) ?? []).length;
    const closes = (url.match(/\)/g) ?? []).length;
    if (closes > opens) {
      url = url.slice(0, -1);
    } else {
      break;
    }
  }
  return url;
}

export function extractReadmeLinks(markdown: string): {
  externalUrls: string[];
  relativePaths: string[];
} {
  const cleaned = stripInlineCode(stripFencedCodeBlocks(markdown));
  const externalSet = new Set<string>();
  const relativeSet = new Set<string>();

  const recordTarget = (rawTarget: string) => {
    const trimmed = rawTarget.trim().split(/\s+/)[0] ?? "";
    const target = cleanUrl(trimmed);
    if (!target) return;
    if (
      target.startsWith("#") ||
      target.startsWith("mailto:") ||
      target.startsWith("tel:") ||
      target.startsWith("javascript:") ||
      target.startsWith("data:")
    ) {
      return;
    }

    if (/^https?:\/\//i.test(target)) {
      try {
        const parsed = new URL(target);
        if (!SKIP_HOSTS.has(parsed.hostname.toLowerCase())) {
          externalSet.add(parsed.toString());
        }
      } catch {
        externalSet.add(target);
      }
      return;
    }

    // Relative repo path (strip query/fragment)
    const noFrag = target.split("#")[0]?.split("?")[0] ?? "";
    if (noFrag) {
      try {
        relativeSet.add(decodeURIComponent(noFrag));
      } catch {
        relativeSet.add(noFrag);
      }
    }
  };

  // Markdown inline links & images: [text](url "optional title")
  for (const match of cleaned.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/g)) {
    if (match[1]) recordTarget(match[1]);
  }

  // Reference-style definitions: [ref]: url
  for (const match of cleaned.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/gm)) {
    if (match[1]) recordTarget(match[1]);
  }

  // Autolinks: <https://...>
  for (const match of cleaned.matchAll(/<(https?:\/\/[^>\s]+)>/gi)) {
    if (match[1]) recordTarget(match[1]);
  }

  // Bare URLs (not already captured inside parens/angle brackets)
  for (const match of cleaned.matchAll(/(?<![(<"'])(https?:\/\/[^\s)>"']+)/gi)) {
    if (match[1]) recordTarget(match[1]);
  }

  return {
    externalUrls: [...externalSet],
    relativePaths: [...relativeSet],
  };
}

interface LinkProbeResult {
  url: string;
  ok: boolean;
  ambiguous: boolean;
  status?: number;
  error?: string;
}

async function probeUrl(url: string, parentSignal: AbortSignal): Promise<LinkProbeResult> {
  try {
    new URL(url);
  } catch {
    return { url, ok: false, ambiguous: false, error: "Invalid URL" };
  }

  const doFetch = async (method: "HEAD" | "GET") => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LINK_TIMEOUT_MS);
    const onParent = () => controller.abort();
    parentSignal.addEventListener("abort", onParent, { once: true });
    try {
      return await fetch(url, {
        method,
        redirect: "follow",
        signal: controller.signal,
        headers: {
          "User-Agent": "ash-cli/0.0.0 (+https://github.com/UCYT5040/ASH)",
        },
      });
    } finally {
      clearTimeout(timer);
      parentSignal.removeEventListener("abort", onParent);
    }
  };

  try {
    let res = await doFetch("HEAD");
    // Many sites disallow HEAD or return false 403/400 on HEAD.
    if (res.status === 405 || res.status === 403 || res.status === 400) {
      res = await doFetch("GET");
    }
    if (res.ok || (res.status >= 300 && res.status < 400)) {
      return { url, ok: true, ambiguous: false, status: res.status };
    }
    // Bot protection / rate limit / transient 5xx -> warn instead of hard broken
    if (res.status === 403 || res.status === 429 || res.status >= 500) {
      return { url, ok: false, ambiguous: true, status: res.status, error: `HTTP ${res.status}` };
    }
    return { url, ok: false, ambiguous: false, status: res.status, error: `HTTP ${res.status}` };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const isTimeout = /abort|timeout/i.test(msg);
    return { url, ok: false, ambiguous: isTimeout, error: msg };
  }
}

async function probeAllUrls(
  urls: readonly string[],
  signal: AbortSignal,
): Promise<LinkProbeResult[]> {
  const results = new Array<LinkProbeResult>(urls.length);
  let next = 0;

  async function worker() {
    while (!signal.aborted) {
      const idx = next++;
      if (idx >= urls.length) return;
      results[idx] = await probeUrl(urls[idx]!, signal);
    }
  }

  await Promise.all(Array.from({ length: Math.min(LINK_CONCURRENCY, urls.length) }, () => worker()));
  return results.filter((r): r is LinkProbeResult => Boolean(r));
}

export const readmeLinksCheck = defineCheck({
  id: "readme-links",
  title: "README links valid",
  description: "Checks that relative file links and external HTTP(S) links in the README resolve.",
  tier: "static",
  severity: "warning",
  requires: ["repo"],
  async run({ repo, signal }) {
    if (!repo) {
      return { status: "skip", summary: "Repository was not cloned." };
    }

    const readme = await loadReadme(repo);
    if (!readme) {
      return { status: "skip", summary: "No README found." };
    }

    const { externalUrls, relativePaths } = extractReadmeLinks(readme.content);
    if (externalUrls.length === 0 && relativePaths.length === 0) {
      return { status: "pass", summary: `No links found in ${readme.file}.` };
    }

    const readmeDir = path.posix.dirname(readme.file);
    const brokenRelative: string[] = [];
    for (const rel of relativePaths) {
      const normalized = rel.startsWith("/") ? rel.slice(1) : path.posix.join(readmeDir === "." ? "" : readmeDir, rel);
      try {
        const exists = await repo.hasFile(normalized);
        if (!exists) {
          // Directory links like `./docs/` are valid if tracked files start with that prefix
          brokenRelative.push(rel);
        }
      } catch {
        brokenRelative.push(rel);
      }
    }

    // Filter out relative directory links that match tracked files under that directory.
    let finalBrokenRelative = brokenRelative;
    if (brokenRelative.length > 0) {
      const tracked = await repo.listFiles({ signal });
      finalBrokenRelative = brokenRelative.filter((rel) => {
        const prefix = rel.replace(/^\.\//, "").replace(/^\/+/, "").replace(/\/+$/, "");
        if (!prefix) return false;
        return !tracked.some((f) => f === prefix || f.startsWith(`${prefix}/`));
      });
    }

    const truncated = externalUrls.length > MAX_EXTERNAL_URLS;
    const prioritized = [
      ...externalUrls.filter((u) => !isBadgeUrl(u)),
      ...externalUrls.filter((u) => isBadgeUrl(u)),
    ];
    const toProbe = prioritized.slice(0, MAX_EXTERNAL_URLS);
    const probeResults = toProbe.length > 0 ? await probeAllUrls(toProbe, signal) : [];

    const brokenExternal = probeResults.filter((r) => !r.ok && !r.ambiguous);
    const ambiguousExternal = probeResults.filter((r) => !r.ok && r.ambiguous);

    const evidence: CheckEvidence[] = [
      { type: "metric", label: "externalChecked", value: String(probeResults.length) },
      { type: "metric", label: "relativeChecked", value: String(relativePaths.length) },
    ];
    if (truncated) {
      evidence.push({
        type: "text",
        label: "truncated",
        value: `Only checked first ${MAX_EXTERNAL_URLS} of ${externalUrls.length} external URLs.`,
      });
    }
    for (const rel of finalBrokenRelative.slice(0, 10)) {
      evidence.push({ type: "text", label: "broken-relative", value: rel });
    }
    for (const item of brokenExternal.slice(0, 10)) {
      evidence.push({ type: "link", label: "broken", value: `${item.url} (${item.error})` });
    }
    for (const item of ambiguousExternal.slice(0, 10)) {
      evidence.push({ type: "link", label: "unverified", value: `${item.url} (${item.error})` });
    }

    if (finalBrokenRelative.length > 0 || brokenExternal.length > 0) {
      const parts: string[] = [];
      if (brokenExternal.length > 0) parts.push(`${brokenExternal.length} broken URL(s)`);
      if (finalBrokenRelative.length > 0) parts.push(`${finalBrokenRelative.length} missing local link(s)`);
      if (ambiguousExternal.length > 0) parts.push(`${ambiguousExternal.length} unverified`);
      return {
        status: "fail",
        summary: `Found ${parts.join(", ")} in ${readme.file}.`,
        evidence,
      };
    }

    if (ambiguousExternal.length > 0) {
      return {
        status: "warn",
        summary: `${ambiguousExternal.length} link(s) in ${readme.file} could not be verified (timeout/bot protection/5xx).`,
        evidence,
      };
    }

    return {
      status: "pass",
      summary: `All ${probeResults.length} external and ${relativePaths.length} relative link(s) in ${readme.file} resolved.`,
      evidence,
    };
  },
});
