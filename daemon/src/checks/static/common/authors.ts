import type { AriProject } from "@ash/shared";

export interface KnownMakerIdentity {
  names: Set<string>;
  emails: Set<string>;
  handles: Set<string>;
}

const BOT_PATTERN = /\[bot\]$|^dependabot|^renovate|^github-actions|^vercel\[bot\]|^netlify\[bot\]/i;
const GITHUB_NOREPLY_RE = /^(?:\d+\+)?([^@]+)@users\.noreply\.github\.com$/i;

function normalizeToken(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

export function extractGitHubHandle(email: string): string | null {
  const match = email.trim().match(GITHUB_NOREPLY_RE);
  return match && match[1] ? match[1].toLowerCase() : null;
}

export function isBotIdentity(name: string, email: string): boolean {
  return BOT_PATTERN.test(name.trim()) || BOT_PATTERN.test(email.trim());
}

export function collectMakerIdentities(project: AriProject): KnownMakerIdentity {
  const names = new Set<string>();
  const emails = new Set<string>();
  const handles = new Set<string>();

  const addName = (raw: string | null | undefined) => {
    if (!raw) return;
    const norm = normalizeToken(raw);
    if (norm) names.add(norm);
  };

  const addEmail = (raw: string | null | undefined) => {
    if (!raw) return;
    const norm = normalizeToken(raw);
    if (!norm) return;
    emails.add(norm);
    const handle = extractGitHubHandle(norm);
    if (handle) handles.add(handle);
    const local = norm.split("@")[0];
    if (local) handles.add(local);
  };

  for (const maker of project.makers) {
    addName(maker.name);
    addEmail(maker.email);
  }
  for (const author of project.authors) {
    addName(author.name);
    addEmail(author.email);
  }
  if (project.collaborators) {
    for (const collab of project.collaborators) {
      addName(collab.name);
    }
  }
  for (const part of project.ship.author.split(/\s*(?:&|,|\band\b)\s*/i)) {
    addName(part);
  }

  // Add the GitHub repo owner handle as a fallback match ONLY if it resembles a known single maker?
  // No — keep matching strict to Ari maker/author/collaborator identities to avoid masking forks.

  return { names, emails, handles };
}

export function matchesMakerIdentity(
  authorName: string,
  authorEmail: string,
  known: KnownMakerIdentity,
): boolean {
  const normEmail = normalizeToken(authorEmail);
  const normName = normalizeToken(authorName);

  if (normEmail && known.emails.has(normEmail)) {
    return true;
  }

  if (normName && known.names.has(normName)) {
    return true;
  }

  const ghHandle = extractGitHubHandle(normEmail);
  if (ghHandle && known.handles.has(ghHandle)) {
    return true;
  }

  // Check if commit author name directly equals a known email local-part / handle (e.g. single-word GitHub username)
  if (normName && !normName.includes(" ") && known.handles.has(normName)) {
    return true;
  }

  return false;
}

export function parseGitHubOwnerRepo(rawUrl: string): { owner: string; repo: string } | null {
  try {
    const url = new URL(rawUrl.trim());
    if (url.hostname.toLowerCase() !== "github.com") return null;
    const parts = url.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
    if (parts.length < 2) return null;
    const owner = parts[0]!;
    const repo = parts[1]!.replace(/\.git$/i, "");
    if (!owner || !repo) return null;
    return { owner, repo };
  } catch {
    return null;
  }
}
