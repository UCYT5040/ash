import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AriProject } from "@ash/shared";
import { ACP_CHECK_SPECS } from "../src/checks/acp/specs";
import { selectChecks } from "../src/checks/registry";
import { openLocalRepo, runGit } from "../src/checks/repo";
import { runChecks } from "../src/checks/runner";
import { ariFlagsCheck } from "../src/checks/static/ari-flags";
import { commitFrequencyCheck } from "../src/checks/static/commit-frequency";
import { nonCodeFileHoursCheck } from "../src/checks/static/non-code-file-hours";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ash-triage-checks-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function makeProject(overrides: Partial<AriProject> = {}): AriProject {
  return {
    ship: {
      id: "sub_1",
      projectId: "proj_1",
      title: "Example App",
      description: "Test project",
      author: "Ada",
      authorSlackId: null,
      status: "pending",
      ingestVersion: 1,
      version: 1,
      track: "software",
      repoUrl: "https://github.com/example/app",
      extraRepoUrls: [],
      demoUrl: "https://example.com",
      thumbnailUrl: null,
      meta: null,
      color: "#338eda",
      receivedAt: "2026-12-24T00:00:00.000Z",
      ago: "1h",
      priority: false,
    },
    collaborators: null,
    makers: [],
    authors: [],
    hackatimeProjects: [],
    fileHours: null,
    pastProjects: [],
    evidence: { commits: [], clips: [], devlogs: [] },
    hours: {
      hackatimeSeconds: 3600,
      devlogSeconds: 0,
      lapseSeconds: 0,
      afterLastCommitSeconds: 0,
      programSeconds: 0,
      aiDiscountedSeconds: 0,
    },
    settlementEvidence: {
      commits: [],
      devlogs: [],
      clips: [],
      ship: { hackatimeSeconds: 3600, afterLastCommitSeconds: 0, programSeconds: 0 },
      collaborators: [],
    },
    deductionLabel: null,
    automaticCutNotes: [],
    rules: { hoursJustification: false, allowDeflation: false },
    update: null,
    warnings: [],
    liveChecks: null,
    snapshot: { version: 1, synced: true, syncedAgo: "1m", issue: null },
    checklist: [],
    fixes: [],
    snippets: [],
    customFields: [],
    pastReviews: [],
    draft: null,
    recorded: null,
    lock: { claimable: true, mine: false, readOnly: false, byName: null },
    viewer: {
      canReview: true,
      canSecondPass: false,
      canOverride: false,
      canUseVms: false,
      canViewReviewed: true,
      operatesProgram: false,
      isPoc: false,
    },
    state: {
      decided: false,
      closed: false,
      secondPass: false,
      heldByViewer: false,
      canEditHeld: false,
      canRevert: false,
      canManageVm: false,
      canLaunchVm: false,
      holds: {},
    },
    reviewGoal: { weekCount: 0, goal: 10 },
    nav: { index: 0, total: 1, inQueue: true, previousId: null, nextId: null, track: "software" },
    vmEnabled: false,
    vm: null,
    privatePanels: {},
    ...overrides,
  };
}

describe("checks/static/ari-flags", () => {
  test("passes on clean FRAUD passed-fraud-review flag while preserving details", async () => {
    const project = makeProject({
      warnings: [
        {
          id: "w1",
          kind: "FRAUD",
          severity: "warn",
          title: "Passed fraud review",
          what: "Ada: 9/10\nlgtm",
          action: "Already reviewed by the Hack Club fraud team.",
          matched: [{ key: "Ada", value: "9/10" }],
        },
      ],
    });
    const [res] = await runChecks({
      checks: [ariFlagsCheck],
      project,
      program: "prog_1",
      repo: null,
    });
    expect(res?.status).toBe("pass");
    expect(res?.summary).toContain("passed cleanly");
    expect(res?.evidence?.some((e) => e.label.includes("FRAUD"))).toBe(true);
  });

  test("warns on FRAUD with deflation, DOUBLE_DIP with 0 new time, and AI discount", async () => {
    const project = makeProject({
      warnings: [
        {
          id: "w1",
          kind: "FRAUD",
          severity: "warn",
          title: "Passed fraud review",
          what: "Bob: 10/10, 5h deflated\nai typing",
          action: "Already reviewed.",
          matched: [
            { key: "Bob", value: "10/10" },
            { key: "Deflated hours", value: "5h" },
            { key: "Deflation reason", value: "ai typing" },
          ],
        },
        {
          id: "w2",
          kind: "DOUBLE_DIP",
          severity: "danger",
          title: "Double-dipped hours",
          what: "All hours were already paid elsewhere.",
          action: "Reject if nothing on this ship is new.",
          matched: [{ key: "New on this ship", value: "0m" }],
        },
      ],
      hours: {
        hackatimeSeconds: 7200,
        devlogSeconds: 0,
        lapseSeconds: 0,
        afterLastCommitSeconds: 0,
        programSeconds: 0,
        aiDiscountedSeconds: 1800,
      },
    });

    const [res] = await runChecks({
      checks: [ariFlagsCheck],
      project,
      program: "prog_1",
      repo: null,
    });
    expect(res?.status).toBe("warn");
    expect(res?.summary).toContain("deflated 5h");
    expect(res?.summary).toContain("DOUBLE_DIP (0 new time");
    expect(res?.summary).toContain("AI-discounted 30m");
  });
});

describe("checks/static/commit-frequency", () => {
  test("passes when commits average <= 1h/commit", async () => {
    const project = makeProject({
      hours: {
        hackatimeSeconds: 5400,
        devlogSeconds: 0,
        lapseSeconds: 0,
        afterLastCommitSeconds: 0,
        programSeconds: 0,
        aiDiscountedSeconds: 0,
      },
      evidence: {
        clips: [],
        devlogs: [],
        commits: [
          {
            id: "c1",
            hash: "aaaaaaa",
            message: "feat: A",
            committedAt: "2026-12-24T01:00:00Z",
            when: "1h ago",
            additions: 100,
            deletions: 10,
            codingSeconds: 2700,
            htSeen: true,
            makerId: "m1",
            people: [],
          },
          {
            id: "c2",
            hash: "bbbbbbb",
            message: "feat: B",
            committedAt: "2026-12-24T02:00:00Z",
            when: "now",
            additions: 120,
            deletions: 5,
            codingSeconds: 2700,
            htSeen: true,
            makerId: "m1",
            people: [],
          },
        ],
      },
    });

    const [res] = await runChecks({
      checks: [commitFrequencyCheck],
      project,
      program: "prog_1",
      repo: null,
    });
    expect(res?.status).toBe("pass");
    expect(res?.summary).toContain("amazing");
  });

  test("warns on >2h commit and uses git numstat fallback when Ari churn is 0", async () => {
    const dir = await makeTempDir();
    await runGit(["init", "-b", "main"], { cwd: dir });
    await runGit(["config", "user.name", "Tester"], { cwd: dir });
    await runGit(["config", "user.email", "test@example.com"], { cwd: dir });
    await writeFile(path.join(dir, "app.ts"), "export const x = 1;\n", "utf8");
    await runGit(["add", "app.ts"], { cwd: dir });
    await runGit(["commit", "-m", "tiny change"], { cwd: dir });
    const repo = await openLocalRepo(dir);

    const project = makeProject({
      hours: {
        hackatimeSeconds: 10800,
        devlogSeconds: 0,
        lapseSeconds: 0,
        afterLastCommitSeconds: 0,
        programSeconds: 0,
        aiDiscountedSeconds: 0,
      },
      evidence: {
        clips: [],
        devlogs: [],
        commits: [
          {
            id: "c1",
            hash: repo.commitSha,
            message: "tiny change",
            committedAt: "2026-12-24T03:00:00Z",
            when: "now",
            additions: 0,
            deletions: 0,
            codingSeconds: 10800, // 3h
            htSeen: true,
            makerId: "m1",
            people: [],
          },
        ],
      },
    });

    const [res] = await runChecks({
      checks: [commitFrequencyCheck],
      project,
      program: "prog_1",
      repo,
    });
    expect(res?.status).toBe("warn");
    expect(res?.summary).toContain("1 commit(s) > 2h");
    expect(res?.summary).toContain("low-content-ratio");
  });
});

describe("checks/static/non-code-file-hours", () => {
  test("warns when excessive time is spent on md/json/txt files and does not penalize art assets", async () => {
    const project = makeProject({
      fileHours: [
        { path: "README.md", seconds: 3600, bytes: null, status: "head" },
        { path: "data/config.json", seconds: 1800, bytes: null, status: "head" },
        { path: "src/main.ts", seconds: 3600, bytes: null, status: "head" },
      ],
    });
    const [res] = await runChecks({
      checks: [nonCodeFileHoursCheck],
      project,
      program: "prog_1",
      repo: null,
    });
    expect(res?.status).toBe("warn");
    expect(res?.summary).toContain("60%");

    const artProject = makeProject({
      fileHours: [
        { path: "sprites/hero.aseprite", seconds: 14400, bytes: null, status: "head" },
        { path: "src/game.ts", seconds: 3600, bytes: null, status: "head" },
        { path: "README.md", seconds: 600, bytes: null, status: "head" },
      ],
    });
    const [artRes] = await runChecks({
      checks: [nonCodeFileHoursCheck],
      project: artProject,
      program: "prog_1",
      repo: null,
    });
    expect(artRes?.status).toBe("pass");
  });
});

describe("checks/acp/specs", () => {
  test("registers all ACP checks separately from static checks", () => {
    const acp = selectChecks({ tier: "acp" });
    expect(acp.map((c) => c.id)).toEqual(ACP_CHECK_SPECS.map((s) => s.id));
    expect(acp.map((c) => c.id)).toContain("ai-use-declared");
    expect(acp.map((c) => c.id)).toContain("ai-slop");
    expect(acp.map((c) => c.id)).toContain("repeat-project");
    expect(acp.map((c) => c.id)).toContain("project-works");
    expect(acp.map((c) => c.id)).toContain("paid-work");
    expect(acp.map((c) => c.id)).toContain("external-hackathon");
    expect(acp.map((c) => c.id)).toContain("school-work");
    expect(acp.map((c) => c.id)).toContain("double-dip-no-new-time");
    expect(acp).toHaveLength(10);

    const statics = selectChecks({ tier: "static" });
    expect(statics.some((c) => c.tier === "acp")).toBe(false);
    expect(statics.map((c) => c.id)).toContain("ari-flags");
    expect(statics.map((c) => c.id)).toContain("commit-frequency");
    expect(statics.map((c) => c.id)).toContain("non-code-file-hours");
    expect(statics.map((c) => c.id)).toContain("block-coding");
  });
});
