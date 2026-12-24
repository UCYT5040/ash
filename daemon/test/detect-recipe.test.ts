import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DemoRecipeSchema, type AriProject } from "@ash/shared";
import { openLocalRepo, runGit } from "../src/checks/repo";
import { classifyDemoUrl } from "../src/runner/demo-url";
import { detectDemoRecipe, formatDemoRecipeForAcp } from "../src/runner/detect-recipe";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ash-detect-"));
  tempDirs.push(dir);
  return dir;
}

async function initRepo(dir: string) {
  await runGit(["init", "-b", "main"], { cwd: dir });
  await runGit(["config", "user.name", "Tester"], { cwd: dir });
  await runGit(["config", "user.email", "test@example.com"], { cwd: dir });
}

function makeProject(demoUrl: string | null, clipUrl?: string): AriProject {
  return {
    ship: {
      id: "sub_1",
      projectId: "proj_1",
      title: "Sample",
      description: "Sample project",
      author: "Ada",
      authorSlackId: null,
      status: "pending",
      ingestVersion: 1,
      version: 1,
      track: "software",
      repoUrl: "https://github.com/ada/sample",
      extraRepoUrls: [],
      demoUrl,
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
    evidence: {
      commits: [],
      clips: clipUrl
        ? [
            {
              id: "c1",
              at: "2026-12-24T00:00:00.000Z",
              when: "1h",
              lengthSeconds: 30,
              note: "",
              url: clipUrl,
              thumbnailUrl: null,
              makerId: null,
              makerName: null,
            },
          ]
        : [],
      devlogs: [],
    },
    hours: {
      hackatimeSeconds: 0,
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
      ship: { hackatimeSeconds: 0, afterLastCommitSeconds: 0, programSeconds: 0 },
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

describe("runner/demo-url", () => {
  test("classifies live web, registries, releases, videos, and disallowed hosts", () => {
    expect(classifyDemoUrl("https://cool.vercel.app").kind).toBe("web");
    expect(classifyDemoUrl("https://ada.itch.io/game").kind).toBe("web");
    expect(classifyDemoUrl("https://pypi.org/project/my-cli/")).toMatchObject({
      kind: "registry",
      registry: "pypi",
      packageName: "my-cli",
    });
    expect(classifyDemoUrl("https://www.npmjs.com/package/@scope/tool")).toMatchObject({
      kind: "registry",
      registry: "npm",
      packageName: "@scope/tool",
    });
    expect(classifyDemoUrl("https://github.com/ada/app/releases/download/v1/app.exe")).toMatchObject({
      kind: "github-release",
      isWindowsExe: true,
    });
    expect(classifyDemoUrl("https://youtu.be/abc123").kind).toBe("video");
    expect(classifyDemoUrl("https://app.onrender.com").kind).toBe("disallowed");
    expect(classifyDemoUrl("https://app.streamlit.app").kind).toBe("disallowed");
    expect(classifyDemoUrl("https://drive.google.com/file/d/x/view").kind).toBe("disallowed");
    expect(
      classifyDemoUrl("https://github.com/ada/app", { repoUrl: "https://github.com/ada/app" }).kind,
    ).toBe("disallowed");
    expect(
      classifyDemoUrl("https://git.custom.dev/ada/app", { repoUrl: "https://git.custom.dev/ada/app" }).kind,
    ).toBe("disallowed");
    expect(
      classifyDemoUrl("https://ada.github.io/app", { repoUrl: "https://github.com/ada/app" }).kind,
    ).toBe("web");
  });
});

describe("runner/detect-recipe", () => {
  test("detects high-confidence live URL and returns null for disallowed/repo-host URLs", async () => {
    const live = await detectDemoRecipe({ project: makeProject("https://cool.vercel.app") });
    expect(DemoRecipeSchema.parse(live)).toMatchObject({
      kind: "live-url",
      source: "deterministic",
      confidence: "high",
      launchMode: "browser",
      url: "https://cool.vercel.app/",
    });

    const bad = await detectDemoRecipe({ project: makeProject("https://bad.onrender.com") });
    expect(bad).toBeNull();

    const repoAsDemo = await detectDemoRecipe({ project: makeProject("https://github.com/ada/sample") });
    expect(repoAsDemo).toBeNull();
  });

  test("detects package registries and GitHub Windows releases", async () => {
    const pypi = await detectDemoRecipe({
      project: makeProject("https://pypi.org/project/coolcli/"),
    });
    expect(pypi).toMatchObject({
      kind: "local",
      confidence: "medium",
      launchMode: "terminal",
      installCmd: "pip install coolcli",
      startCmd: "coolcli",
    });

    const winExe = await detectDemoRecipe({
      project: makeProject("https://github.com/ada/app/releases/download/v1/setup.exe"),
    });
    expect(winExe).toMatchObject({
      kind: "local",
      confidence: "low",
      launchMode: "gui",
    });
    expect(winExe?.notes?.join(" ")).toContain("bottles");
  });

  test("detects static index.html, package.json (lockfile-aware), pyproject.toml, and Cargo.toml", async () => {
    const htmlDir = await makeTempDir();
    await initRepo(htmlDir);
    await writeFile(path.join(htmlDir, "index.html"), "<h1>Hi</h1>", "utf8");
    await runGit(["add", "index.html"], { cwd: htmlDir });
    await runGit(["commit", "-m", "site"], { cwd: htmlDir });
    const htmlRecipe = await detectDemoRecipe({
      project: makeProject(null),
      repo: await openLocalRepo(htmlDir),
    });
    expect(htmlRecipe).toMatchObject({
      kind: "local",
      confidence: "high",
      launchMode: "browser",
      port: 8000,
    });

    const bunDir = await makeTempDir();
    await initRepo(bunDir);
    await writeFile(
      path.join(bunDir, "package.json"),
      JSON.stringify({ name: "my-tool", bin: { mytool: "./index.js" } }),
      "utf8",
    );
    await writeFile(path.join(bunDir, "bun.lock"), "", "utf8");
    await runGit(["add", "."], { cwd: bunDir });
    await runGit(["commit", "-m", "cli"], { cwd: bunDir });
    const bunRecipe = await detectDemoRecipe({
      project: makeProject(null),
      repo: await openLocalRepo(bunDir),
    });
    expect(bunRecipe).toMatchObject({
      kind: "local",
      confidence: "medium",
      launchMode: "terminal",
      installCmd: "bun install",
      startCmd: "mytool",
    });

    const pyDir = await makeTempDir();
    await initRepo(pyDir);
    await writeFile(
      path.join(pyDir, "pyproject.toml"),
      '[project]\nname = "demo"\n[project.scripts]\ndemocli = "demo:main"\n',
      "utf8",
    );
    await runGit(["add", "."], { cwd: pyDir });
    await runGit(["commit", "-m", "py"], { cwd: pyDir });
    const pyRecipe = await detectDemoRecipe({
      project: makeProject(null),
      repo: await openLocalRepo(pyDir),
    });
    expect(pyRecipe).toMatchObject({
      kind: "local",
      confidence: "medium",
      launchMode: "terminal",
      startCmd: "democli",
    });

    const rsDir = await makeTempDir();
    await initRepo(rsDir);
    await writeFile(
      path.join(rsDir, "Cargo.toml"),
      '[package]\nname = "rsapp"\nversion = "0.1.0"\n[[bin]]\nname = "rsbin"\n',
      "utf8",
    );
    await runGit(["add", "."], { cwd: rsDir });
    await runGit(["commit", "-m", "rs"], { cwd: rsDir });
    const rsRecipe = await detectDemoRecipe({
      project: makeProject(null),
      repo: await openLocalRepo(rsDir),
    });
    expect(rsRecipe).toMatchObject({
      kind: "local",
      confidence: "medium",
      launchMode: "terminal",
      startCmd: "cargo run --bin rsbin",
    });
  });

  test("falls back to video clip and formats ACP guidance", async () => {
    const video = await detectDemoRecipe({
      project: makeProject(null, "https://cdn.example.com/demo.mp4"),
    });
    expect(video).toMatchObject({
      kind: "other",
      confidence: "low",
      launchMode: "browser",
      url: "https://cdn.example.com/demo.mp4",
    });

    const highPrompt = formatDemoRecipeForAcp({
      kind: "live-url",
      source: "deterministic",
      confidence: "high",
      launchMode: "browser",
      url: "https://cool.vercel.app/",
    });
    expect(highPrompt).toContain("Do NOT spend extra steps");
    expect(formatDemoRecipeForAcp(null)).toContain("set_demo_recipe");
  });
});
