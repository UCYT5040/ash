import path from "node:path";
import type { CheckEvidence } from "@ash/shared";
import { defineCheck } from "../types";

const WARN_SHARE_THRESHOLD = 0.25; // >= 25% of tracked file time
const WARN_MIN_TOTAL_SECONDS = 1800; // only trigger share threshold if >= 30m total
const WARN_ABS_SECONDS = 7200; // >= 2h on non-code files regardless of share

const DOC_EXTENSIONS = new Set([
  ".md",
  ".mdx",
  ".markdown",
  ".txt",
  ".rst",
  ".adoc",
  ".org",
  ".rtf",
  ".pdf",
  ".doc",
  ".docx",
]);

const DOC_BASENAMES = new Set([
  "readme",
  "license",
  "licence",
  "changelog",
  "contributing",
  "code_of_conduct",
  "todo",
  "notes",
  "journal",
]);

const DATA_CONFIG_EXTENSIONS = new Set([
  ".json",
  ".jsonc",
  ".json5",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".csv",
  ".tsv",
  ".ini",
  ".cfg",
  ".conf",
  ".env",
  ".properties",
  ".lock",
]);

const LOCKFILE_BASENAMES = new Set([
  "package-lock.json",
  "bun.lock",
  "bun.lockb",
  "yarn.lock",
  "pnpm-lock.yaml",
  "cargo.lock",
  "poetry.lock",
  "pipfile.lock",
  "composer.lock",
  "gemfile.lock",
]);

const ASSET_MEDIA_EXTENSIONS = new Set([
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
  ".ttf",
  ".otf",
  ".woff",
  ".woff2",
]);

const BUILD_CACHE_SEGMENTS = [
  "__pycache__/",
  "node_modules/",
  "/dist/",
  "/build/",
  "/.next/",
  "/target/",
  "/.venv/",
];

const BUILD_CACHE_EXTENSIONS = new Set([".pyc", ".pyo", ".class", ".o", ".toc", ".pkg"]);

type FileCategory = "code" | "docs_text" | "data_config" | "asset_media" | "build_cache";

function classifyFile(rawPath: string): FileCategory {
  const normalized = rawPath.replaceAll("\\", "/").toLowerCase();
  const base = path.posix.basename(normalized);
  const ext = path.posix.extname(base);

  if (
    BUILD_CACHE_EXTENSIONS.has(ext) ||
    BUILD_CACHE_SEGMENTS.some((seg) => normalized.includes(seg)) ||
    normalized.startsWith("dist/") ||
    normalized.startsWith("build/")
  ) {
    return "build_cache";
  }

  if (ASSET_MEDIA_EXTENSIONS.has(ext)) {
    return "asset_media";
  }

  if (LOCKFILE_BASENAMES.has(base) || DATA_CONFIG_EXTENSIONS.has(ext) || base.startsWith(".env")) {
    return "data_config";
  }

  if (DOC_EXTENSIONS.has(ext) || DOC_BASENAMES.has(base)) {
    return "docs_text";
  }

  return "code";
}

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0 && m > 0) return `${h}h ${m}m`;
  if (h > 0) return `${h}h`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

export const nonCodeFileHoursCheck = defineCheck({
  id: "non-code-file-hours",
  title: "Excessive non-code file time",
  description:
    "Checks Ari's per-file tracked hours for excessive time spent on Markdown, JSON, TXT, config/lockfiles, and build artifacts (art/media assets reported separately).",
  tier: "static",
  severity: "warning",
  run({ project }) {
    const fileHours = project.fileHours;
    if (!fileHours) {
      return {
        status: "skip",
        summary: "Ari did not include per-file hours for this submission.",
      };
    }

    let totalSeconds = 0;
    let nonCodeSeconds = 0;
    let missingHistorySeconds = 0;
    const byCategory: Record<FileCategory, number> = {
      code: 0,
      docs_text: 0,
      data_config: 0,
      asset_media: 0,
      build_cache: 0,
    };

    const offenders: Array<{ path: string; category: FileCategory; seconds: number; status: string }> = [];

    for (const entry of fileHours) {
      const secs = Math.max(0, entry.seconds);
      if (secs === 0) continue;
      totalSeconds += secs;
      const category = classifyFile(entry.path);
      byCategory[category] += secs;
      if (entry.status === "none") {
        missingHistorySeconds += secs;
      }
      if (category === "docs_text" || category === "data_config" || category === "build_cache") {
        nonCodeSeconds += secs;
        offenders.push({ path: entry.path, category, seconds: secs, status: entry.status });
      }
    }

    if (totalSeconds === 0) {
      return {
        status: "skip",
        summary: "No tracked per-file seconds reported.",
      };
    }

    offenders.sort((a, b) => b.seconds - a.seconds);
    const share = nonCodeSeconds / totalSeconds;
    const sharePct = Math.round(share * 100);

    const evidence: CheckEvidence[] = [
      { type: "metric", label: "totalFileSeconds", value: String(totalSeconds) },
      { type: "metric", label: "nonCodeSeconds", value: String(nonCodeSeconds) },
      { type: "metric", label: "nonCodeSharePct", value: `${sharePct}%` },
      { type: "metric", label: "docsTextSeconds", value: String(byCategory.docs_text) },
      { type: "metric", label: "dataConfigSeconds", value: String(byCategory.data_config) },
      { type: "metric", label: "buildCacheSeconds", value: String(byCategory.build_cache) },
      { type: "metric", label: "assetMediaSeconds", value: String(byCategory.asset_media) },
    ];

    if (missingHistorySeconds > 0) {
      evidence.push({
        type: "metric",
        label: "missingFromRepoSeconds",
        value: String(missingHistorySeconds),
      });
    }

    for (const offender of offenders.slice(0, 8)) {
      evidence.push({
        type: "text",
        label: `non-code (${offender.category})`,
        value: `${offender.path}: ${formatDuration(offender.seconds)}${offender.status === "none" ? " [not in repo]" : ""}`,
      });
    }

    const excessiveShare = totalSeconds >= WARN_MIN_TOTAL_SECONDS && share >= WARN_SHARE_THRESHOLD;
    const excessiveAbsolute = nonCodeSeconds >= WARN_ABS_SECONDS;

    if (excessiveShare || excessiveAbsolute) {
      return {
        status: "warn",
        summary: `${formatDuration(nonCodeSeconds)} (${sharePct}% of ${formatDuration(totalSeconds)}) tracked on non-code files (docs: ${formatDuration(byCategory.docs_text)}, data/config: ${formatDuration(byCategory.data_config)}, build: ${formatDuration(byCategory.build_cache)}).`,
        evidence,
      };
    }

    return {
      status: "pass",
      summary: `Non-code file time is reasonable: ${formatDuration(nonCodeSeconds)} (${sharePct}% of ${formatDuration(totalSeconds)}).`,
      evidence,
    };
  },
});
