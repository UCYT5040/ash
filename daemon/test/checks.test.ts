import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AriProject } from "@ash/shared";
import { CheckSelectionError, selectChecks } from "../src/checks/registry";
import { openLocalRepo, runGit } from "../src/checks/repo";
import { buildAuditBundle, runChecks } from "../src/checks/runner";
import { readmeExistsCheck } from "../src/checks/static/readme-exists";
import { repoUrlCheck } from "../src/checks/static/repo-url";
import { defineCheck } from "../src/checks/types";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ash-checks-"));
  tempDirs.push(dir);
  return dir;
}

function makeFakeProject(repoUrl = "https://github.com/example/app"): AriProject {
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
      repoUrl,
      extraRepoUrls: [],
      demoUrl: null,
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
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("checks/registry", () => {
  test("filters by only/skip and rejects unknown IDs", () => {
    expect(selectChecks({ only: ["readme-exists"] }).map((c) => c.id)).toEqual(["readme-exists"]);
    const withoutRepoUrl = selectChecks({ skip: ["repo-url"] }).map((c) => c.id);
    expect(withoutRepoUrl).not.toContain("repo-url");
    expect(withoutRepoUrl).toContain("readme-exists");
    expect(() => selectChecks({ only: ["does-not-exist"] })).toThrow(CheckSelectionError);
  });
});

describe("checks/runner", () => {
  test("catches thrown errors, skips missing requirements, and reports repoError", async () => {
    const boomCheck = defineCheck({
      id: "boom",
      title: "Boom",
      tier: "static",
      severity: "warning",
      run() {
        throw new Error("kaboom");
      },
    });
    const needsTimeline = defineCheck({
      id: "needs-timeline",
      title: "Needs Timeline",
      tier: "static",
      severity: "info",
      requires: ["timeline"],
      run() {
        return { status: "pass", summary: "ok" };
      },
    });
    const needsRepo = defineCheck({
      id: "needs-repo",
      title: "Needs Repo",
      tier: "static",
      severity: "blocker",
      requires: ["repo"],
      run() {
        return { status: "pass", summary: "ok" };
      },
    });

    const results = await runChecks({
      checks: [boomCheck, needsTimeline, needsRepo],
      project: makeFakeProject(),
      program: "prog_1",
      repo: null,
      repoError: "clone failed",
    });

    expect(results[0]?.status).toBe("error");
    expect(results[0]?.summary).toBe("kaboom");
    expect(results[1]?.status).toBe("skip");
    expect(results[2]?.status).toBe("error");
    expect(results[2]?.summary).toContain("clone failed");
  });

  test("enforces per-check timeout", async () => {
    const slowCheck = defineCheck({
      id: "slow",
      title: "Slow",
      tier: "static",
      severity: "warning",
      async run({ signal }) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, 500);
          signal.addEventListener("abort", () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
          });
        });
        return { status: "pass", summary: "done" };
      },
    });

    const [res] = await runChecks({
      checks: [slowCheck],
      project: makeFakeProject(),
      program: "prog_1",
      repo: null,
      timeoutMs: 30,
    });
    expect(res?.status).toBe("error");
    expect(res?.summary).toContain("timed out");
  });

  test("runs starter checks against a local repo and builds a valid AuditBundle", async () => {
    const dir = await makeTempDir();
    await runGit(["init", "-b", "main"], { cwd: dir });
    await runGit(["config", "user.email", "test@example.com"], { cwd: dir });
    await runGit(["config", "user.name", "Tester"], { cwd: dir });
    await writeFile(path.join(dir, "README.md"), "# My Project\n\nSome docs.\n", "utf8");
    await runGit(["add", "README.md"], { cwd: dir });
    await runGit(["commit", "-m", "initial"], { cwd: dir });

    const repo = await openLocalRepo(dir);
    const project = makeFakeProject("https://github.com/example/my-project");
    const checks = await runChecks({
      checks: [repoUrlCheck, readmeExistsCheck],
      project,
      program: "prog_1",
      repo,
    });

    expect(checks.map((c) => [c.checkId, c.status])).toEqual([
      ["repo-url", "pass"],
      ["readme-exists", "pass"],
    ]);

    const bundle = buildAuditBundle({
      project,
      program: "prog_1",
      commitSha: repo.commitSha,
      auditedBy: "tester@example.com",
      checks,
    });
    expect(bundle.projectId).toBe("sub_1");
    expect(bundle.commitSha).toBe(repo.commitSha);
    expect(bundle.checks).toHaveLength(2);
  });

  test("readme-exists fails when README is missing or empty", async () => {
    const dir = await makeTempDir();
    await runGit(["init", "-b", "main"], { cwd: dir });
    await runGit(["config", "user.email", "test@example.com"], { cwd: dir });
    await runGit(["config", "user.name", "Tester"], { cwd: dir });
    await writeFile(path.join(dir, "index.ts"), "export {};\n", "utf8");
    await runGit(["add", "index.ts"], { cwd: dir });
    await runGit(["commit", "-m", "no readme"], { cwd: dir });

    const repo = await openLocalRepo(dir);
    const [res] = await runChecks({
      checks: [readmeExistsCheck],
      project: makeFakeProject(),
      program: "prog_1",
      repo,
    });
    expect(res?.status).toBe("fail");
    expect(res?.summary).toContain("No README");
  });
});
