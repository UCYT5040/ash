import type { CheckEvidence } from "@ash/shared";
import { defineCheck } from "../types";
import {
  collectMakerIdentities,
  isBotIdentity,
  matchesMakerIdentity,
} from "./common/authors";
import { loadReadme } from "./readme/load";

interface AuthorLineCount {
  name: string;
  email: string;
  lines: number;
  isMaker: boolean;
  isBot: boolean;
}

function parseBlamePorcelain(output: string): Map<string, { name: string; email: string; lines: number }> {
  const counts = new Map<string, { name: string; email: string; lines: number }>();
  let currentName = "";
  let currentEmail = "";

  for (const line of output.split(/\r?\n/)) {
    if (line.startsWith("author ")) {
      currentName = line.slice("author ".length).trim();
    } else if (line.startsWith("author-mail ")) {
      currentEmail = line.slice("author-mail ".length).trim().replace(/^<|>$/g, "");
    } else if (line.startsWith("\t")) {
      const key = `${currentName}\0${currentEmail}`;
      const existing = counts.get(key);
      if (existing) {
        existing.lines += 1;
      } else {
        counts.set(key, { name: currentName, email: currentEmail, lines: 1 });
      }
    }
  }

  return counts;
}

export const readmeAuthorCheck = defineCheck({
  id: "readme-author",
  title: "README written by maker",
  description: "Uses git blame on the README to verify that lines were authored by the submission's maker(s).",
  tier: "static",
  severity: "warning",
  requires: ["repo"],
  async run({ project, repo, signal }) {
    if (!repo) {
      return { status: "skip", summary: "Repository was not cloned." };
    }

    const readme = await loadReadme(repo);
    if (!readme) {
      return { status: "skip", summary: "No README found." };
    }

    if (!repo.commitSha) {
      return { status: "skip", summary: "Repository has no commits to blame." };
    }

    const blame = await repo.git(["blame", "--line-porcelain", "--", readme.file], {
      signal,
      throwOnError: false,
    });
    if (blame.exitCode !== 0) {
      return {
        status: "skip",
        summary: `Could not run git blame on ${readme.file}: ${blame.stderr.trim() || "unknown error"}`,
      };
    }

    const known = collectMakerIdentities(project);
    const rawCounts = parseBlamePorcelain(blame.stdout);
    const breakdown: AuthorLineCount[] = [...rawCounts.values()]
      .map((entry) => ({
        ...entry,
        isMaker: matchesMakerIdentity(entry.name, entry.email, known),
        isBot: isBotIdentity(entry.name, entry.email),
      }))
      .sort((a, b) => b.lines - a.lines);

    const humanLines = breakdown.filter((b) => !b.isBot).reduce((sum, b) => sum + b.lines, 0);
    if (humanLines === 0) {
      return { status: "skip", summary: `${readme.file} has no blamed human-authored lines.` };
    }

    const makerLines = breakdown.filter((b) => b.isMaker).reduce((sum, b) => sum + b.lines, 0);
    const nonMakerAuthors = breakdown.filter((b) => !b.isMaker && !b.isBot);
    const makerShare = makerLines / humanLines;

    const evidence: CheckEvidence[] = [
      { type: "text", label: "file", value: readme.file },
      { type: "metric", label: "makerShare", value: `${(makerShare * 100).toFixed(1)}%` },
      ...breakdown.slice(0, 8).map((b) => ({
        type: "text" as const,
        label: b.isMaker ? "maker" : b.isBot ? "bot" : "other",
        value: `${b.name} <${b.email}> (${b.lines} line(s))`,
      })),
    ];

    if (nonMakerAuthors.length === 0) {
      return {
        status: "pass",
        summary: `All ${makerLines} line(s) in ${readme.file} are attributed to the maker(s).`,
        evidence,
      };
    }

    if (makerLines === 0) {
      return {
        status: "warn",
        summary: `No lines in ${readme.file} matched the submission maker(s) (authored by ${nonMakerAuthors.map((a) => a.name).join(", ")}).`,
        evidence,
      };
    }

    return {
      status: "warn",
      summary: `${(makerShare * 100).toFixed(0)}% of ${readme.file} is attributed to maker(s); ${nonMakerAuthors.length} other author(s) contributed.`,
      evidence,
    };
  },
});
