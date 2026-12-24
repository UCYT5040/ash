import type { CheckEvidence } from "@ash/shared";
import { defineCheck } from "../types";
import {
  collectMakerIdentities,
  isBotIdentity,
  matchesMakerIdentity,
} from "./common/authors";

interface ContributorStat {
  name: string;
  email: string;
  commits: number;
  isMaker: boolean;
  isBot: boolean;
}

export const otherContributorsCheck = defineCheck({
  id: "other-contributors",
  title: "Other contributors",
  description: "Checks git history for commit authors who are not listed as makers/collaborators on the submission.",
  tier: "static",
  severity: "info",
  requires: ["repo"],
  async run({ project, repo, signal }) {
    if (!repo) {
      return { status: "skip", summary: "Repository was not cloned." };
    }
    if (!repo.commitSha) {
      return { status: "skip", summary: "Repository has no commits." };
    }

    const log = await repo.git(["log", "--format=%aN%x00%aE"], { signal });
    const counts = new Map<string, { name: string; email: string; commits: number }>();

    for (const rawLine of log.stdout.split(/\r?\n/)) {
      if (!rawLine) continue;
      const [name = "", email = ""] = rawLine.split("\0");
      const key = `${name.trim().toLowerCase()}\0${email.trim().toLowerCase()}`;
      const existing = counts.get(key);
      if (existing) {
        existing.commits += 1;
      } else {
        counts.set(key, { name: name.trim(), email: email.trim(), commits: 1 });
      }
    }

    const known = collectMakerIdentities(project);
    const contributors: ContributorStat[] = [...counts.values()]
      .map((entry) => ({
        ...entry,
        isMaker: matchesMakerIdentity(entry.name, entry.email, known),
        isBot: isBotIdentity(entry.name, entry.email),
      }))
      .sort((a, b) => b.commits - a.commits);

    const others = contributors.filter((c) => !c.isMaker && !c.isBot);
    const bots = contributors.filter((c) => c.isBot);

    const evidence: CheckEvidence[] = [
      ...contributors.slice(0, 15).map((c) => ({
        type: "text" as const,
        label: c.isMaker ? "maker" : c.isBot ? "bot" : "other",
        value: `${c.name} <${c.email}> (${c.commits} commit(s))`,
      })),
    ];

    if (others.length === 0) {
      const botNote = bots.length > 0 ? ` (${bots.length} bot account(s) ignored)` : "";
      return {
        status: "pass",
        summary: `Only submission maker(s) contributed commits${botNote}.`,
        evidence,
      };
    }

    return {
      status: "warn",
      summary: `Found ${others.length} non-maker contributor(s): ${others.slice(0, 3).map((c) => c.name).join(", ")}${others.length > 3 ? "…" : ""}.`,
      evidence,
    };
  },
});
