import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AriProject } from "@ash/shared";
import { openLocalRepo, runGit } from "../src/checks/repo";
import { runChecks } from "../src/checks/runner";
import { committedExecutablesCheck } from "../src/checks/static/committed-executables";
import { blockCodingCheck } from "../src/checks/static/block-coding";
import { demoHostCheck } from "../src/checks/static/demo-host";
import { isVideoDemoUrl, parseGitHubReleaseUrl } from "../src/runner/demo-url";
import { newCommitsCheck } from "../src/checks/static/new-commits";
import { otherContributorsCheck } from "../src/checks/static/other-contributors";
import { readmeAuthorCheck } from "../src/checks/static/readme-author";
import { extractReadmeLinks, readmeLinksCheck } from "../src/checks/static/readme-links";
import { sourceCodeCheck } from "../src/checks/static/source-code";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ash-new-checks-"));
  tempDirs.push(dir);
  return dir;
}

function makeProject(overrides: Partial<AriProject> = {}): AriProject {
  return {
    ship: {
      id: "sub_1",
      projectId: "proj_1",
      title: "Test App",
      description: "Test",
      author: "Ada Lovelace",
      authorSlackId: null,
      status: "pending",
      ingestVersion: 1,
      version: 1,
      track: "software",
      repoUrl: "https://github.com/ada/test-app",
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
    makers: [
      {
        name: "Ada Lovelace",
        email: "ada@example.com",
        slackId: null,
        hackatimeUserId: null,
      },
    ],
    authors: [{ name: "Ada Lovelace", email: "ada@example.com" }],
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

async function initGitRepo(dir: string, authorName = "Ada Lovelace", authorEmail = "ada@example.com") {
  await runGit(["init", "-b", "main"], { cwd: dir });
  await runGit(["config", "user.name", authorName], { cwd: dir });
  await runGit(["config", "user.email", authorEmail], { cwd: dir });
}

const originalFetch = globalThis.fetch;

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("new static checks", () => {
  test("source-code passes with code files and fails with docs only", async () => {
    const docsDir = await makeTempDir();
    await initGitRepo(docsDir);
    await writeFile(path.join(docsDir, "README.md"), "# Only docs\n", "utf8");
    await runGit(["add", "README.md"], { cwd: docsDir });
    await runGit(["commit", "-m", "docs"], { cwd: docsDir });

    const [docsRes] = await runChecks({
      checks: [sourceCodeCheck],
      project: makeProject(),
      program: "p",
      repo: await openLocalRepo(docsDir),
    });
    expect(docsRes?.status).toBe("fail");
    expect(docsRes?.severity).toBe("blocker");

    const codeDir = await makeTempDir();
    await initGitRepo(codeDir);
    await writeFile(path.join(codeDir, "index.ts"), "console.log('hi');\n", "utf8");
    await runGit(["add", "index.ts"], { cwd: codeDir });
    await runGit(["commit", "-m", "code"], { cwd: codeDir });

    const [codeRes] = await runChecks({
      checks: [sourceCodeCheck],
      project: makeProject(),
      program: "p",
      repo: await openLocalRepo(codeDir),
    });
    expect(codeRes?.status).toBe("pass");
  });

  test("demo-host rejects Streamlit, Render, Google Drive, and uncommon video formats", async () => {
    const cases: Array<{ demoUrl: string; clipUrl?: string; expected: "pass" | "fail" }> = [
      { demoUrl: "https://my-app.streamlit.app", expected: "fail" },
      { demoUrl: "https://my-app.onrender.com", expected: "fail" },
      { demoUrl: "https://drive.google.com/file/d/abc/view", expected: "fail" },
      { demoUrl: "https://cdn.example.com/demo.avi", expected: "fail" },
      { demoUrl: "https://cdn.example.com/demo.mov", expected: "fail" },
      { demoUrl: "https://github.com/ada/test-app", expected: "fail" },
      { demoUrl: "https://github.com/ada/test-app/releases/latest", expected: "pass" },
      { demoUrl: "https://ada.github.io/test-app", expected: "pass" },
      { demoUrl: "https://my-app.vercel.app", expected: "pass" },
      {
        demoUrl: "https://my-app.vercel.app",
        clipUrl: "https://drive.google.com/file/d/xyz/view",
        expected: "fail",
      },
      {
        demoUrl: "https://my-app.vercel.app",
        clipUrl: "https://cdn.example.com/clip.mp4",
        expected: "pass",
      },
    ];

    for (const c of cases) {
      const base = makeProject();
      const project = makeProject({
        ship: { ...base.ship, demoUrl: c.demoUrl },
        evidence: {
          ...base.evidence,
          clips: c.clipUrl
            ? [
                {
                  id: "c1",
                  at: "2026-12-24T00:00:00.000Z",
                  when: "1h",
                  lengthSeconds: 30,
                  note: "",
                  url: c.clipUrl,
                  thumbnailUrl: null,
                  makerId: null,
                  makerName: null,
                },
              ]
            : [],
        },
      });
      const [res] = await runChecks({
        checks: [demoHostCheck],
        project,
        program: "p",
        repo: null,
      });
      expect(res?.status).toBe(c.expected);
      expect(res?.severity).toBe("blocker");
    }
  });

  test("new-commits warns on 0, passes on >0, and scopes to pastReviews when present", async () => {
    const [zeroRes] = await runChecks({
      checks: [newCommitsCheck],
      project: makeProject(),
      program: "p",
      repo: null,
    });
    expect(zeroRes?.status).toBe("warn");
    expect(zeroRes?.severity).toBe("info");

    const commit = (id: string, committedAt: string) => ({
      id,
      hash: id,
      message: "msg",
      committedAt,
      when: "now",
      additions: 1,
      deletions: 0,
      codingSeconds: 60,
      htSeen: true,
      makerId: null,
      people: [],
    });

    const staleAfterReview = makeProject({
      evidence: {
        commits: [commit("c1", "2026-12-01T00:00:00.000Z")],
        clips: [],
        devlogs: [],
      },
      pastReviews: [
        {
          reviewId: "r1",
          shipId: "sub_1",
          version: 1,
          decision: "changes",
          reviewerName: "Rev",
          reviewerColor: "#000",
          reviewerSlackId: null,
          createdAt: "2026-12-10T00:00:00.000Z",
          when: "14d",
          approvedSeconds: null,
          note: null,
          audit: null,
          collaboratorNotes: [],
        },
      ],
    });
    const [staleRes] = await runChecks({
      checks: [newCommitsCheck],
      project: staleAfterReview,
      program: "p",
      repo: null,
    });
    expect(staleRes?.status).toBe("warn");

    const freshAfterReview = makeProject({
      evidence: {
        commits: [
          commit("c1", "2026-12-01T00:00:00.000Z"),
          commit("c2", "2026-12-15T00:00:00.000Z"),
        ],
        clips: [],
        devlogs: [],
      },
      pastReviews: staleAfterReview.pastReviews,
    });
    const [freshRes] = await runChecks({
      checks: [newCommitsCheck],
      project: freshAfterReview,
      program: "p",
      repo: null,
    });
    expect(freshRes?.status).toBe("pass");
    expect(freshRes?.summary).toContain("1 new commit");
  });

  test("extractReadmeLinks ignores code blocks and handles relative links", () => {
    const md = [
      "# Demo",
      "Check [site](https://example.com) and [guide](./docs/guide.md) and #anchor.",
      "```md",
      "[ignored](https://fake.invalid)",
      "```",
    ].join("\n");
    const { externalUrls, relativePaths } = extractReadmeLinks(md);
    expect(externalUrls).toEqual(["https://example.com/"]);
    expect(relativePaths).toEqual(["./docs/guide.md"]);
  });

  test("readme-links fails on broken relative links", async () => {
    const dir = await makeTempDir();
    await initGitRepo(dir);
    await writeFile(path.join(dir, "README.md"), "# Hi\nSee [missing](./missing.md).\n", "utf8");
    await runGit(["add", "README.md"], { cwd: dir });
    await runGit(["commit", "-m", "readme"], { cwd: dir });

    const [res] = await runChecks({
      checks: [readmeLinksCheck],
      project: makeProject(),
      program: "p",
      repo: await openLocalRepo(dir),
    });
    expect(res?.status).toBe("fail");
    expect(res?.severity).toBe("warning");
  });

  test("readme-author and other-contributors distinguish maker vs stranger", async () => {
    const dir = await makeTempDir();
    await initGitRepo(dir, "Ada Lovelace", "ada@example.com");
    await writeFile(path.join(dir, "README.md"), "# Project\nBuilt by Ada.\n", "utf8");
    await runGit(["add", "README.md"], { cwd: dir });
    await runGit(["commit", "-m", "readme by ada"], { cwd: dir });

    const repo = await openLocalRepo(dir);
    const [authorPass, contribPass] = await runChecks({
      checks: [readmeAuthorCheck, otherContributorsCheck],
      project: makeProject(),
      program: "p",
      repo,
    });
    expect(authorPass?.status).toBe("pass");
    expect(contribPass?.status).toBe("pass");

    await runGit(["config", "user.name", "Random Stranger"], { cwd: dir });
    await runGit(["config", "user.email", "stranger@other.org"], { cwd: dir });
    await writeFile(path.join(dir, "README.md"), "# Project\nWritten by stranger.\n", "utf8");
    await runGit(["add", "README.md"], { cwd: dir });
    await runGit(["commit", "-m", "stranger commit"], { cwd: dir });

    const [authorWarn, contribWarn] = await runChecks({
      checks: [readmeAuthorCheck, otherContributorsCheck],
      project: makeProject(),
      program: "p",
      repo: await openLocalRepo(dir),
    });
    expect(authorWarn?.status).toBe("warn");
    expect(contribWarn?.status).toBe("warn");
    expect(contribWarn?.summary).toContain("Random Stranger");
  });

  test("committed-executables detects binary extensions and ELF magic bytes", async () => {
    const dir = await makeTempDir();
    await initGitRepo(dir);
    await writeFile(path.join(dir, "app.exe"), "not real pe", "utf8");
    await writeFile(
      path.join(dir, "helper"),
      Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]),
    );
    await writeFile(path.join(dir, "script.sh"), "#!/bin/sh\necho hi\n", "utf8");
    await runGit(["add", "."], { cwd: dir });
    await runGit(["commit", "-m", "bins"], { cwd: dir });

    const [res] = await runChecks({
      checks: [committedExecutablesCheck],
      project: makeProject(),
      program: "p",
      repo: await openLocalRepo(dir),
    });
    expect(res?.status).toBe("warn");
    expect(res?.severity).toBe("info");
    expect(res?.summary).toContain("2 committed executable");
  });

  test("demo-host fails on matching repo origin and warns on index.html + /releases", async () => {
    const customRepoBase = makeProject();
    const sameOriginProject = makeProject({
      ship: {
        ...customRepoBase.ship,
        repoUrl: "https://git.example.org/ada/site",
        demoUrl: "https://git.example.org/ada/site",
      },
    });
    const [sameOriginRes] = await runChecks({
      checks: [demoHostCheck],
      project: sameOriginProject,
      program: "p",
      repo: null,
    });
    expect(sameOriginRes?.status).toBe("fail");

    const dir = await makeTempDir();
    await initGitRepo(dir);
    await writeFile(path.join(dir, "index.html"), "<h1>Hi</h1>", "utf8");
    await runGit(["add", "index.html"], { cwd: dir });
    await runGit(["commit", "-m", "site"], { cwd: dir });

    const releaseWithHtml = makeProject({
      ship: {
        ...customRepoBase.ship,
        repoUrl: "https://github.com/ada/site",
        demoUrl: "https://github.com/ada/site/releases/latest",
      },
    });
    const [warnRes] = await runChecks({
      checks: [demoHostCheck],
      project: releaseWithHtml,
      program: "p",
      repo: await openLocalRepo(dir),
    });
    expect(warnRes?.status).toBe("warn");
    expect(warnRes?.summary).toContain("index.html");
  });

  test("demo-host rejects notebooks/coding-challenge sites, warns on video demoUrl, and fails source-only GitHub releases", async () => {
    expect(isVideoDemoUrl("https://youtu.be/abc123")).toBe(true);
    expect(isVideoDemoUrl("https://cdn.example.com/demo.mp4")).toBe(true);
    expect(isVideoDemoUrl("https://my-app.vercel.app")).toBe(false);

    expect(parseGitHubReleaseUrl("https://github.com/ada/tool/releases/tag/v1.0.0")).toEqual({
      owner: "ada",
      repo: "tool",
      tag: "v1.0.0",
    });
    expect(parseGitHubReleaseUrl("https://github.com/ada/tool/releases/latest")).toEqual({
      owner: "ada",
      repo: "tool",
      tag: null,
    });
    expect(parseGitHubReleaseUrl("https://my-app.vercel.app/releases")).toBeNull();

    const disallowedUrls = [
      "https://colab.research.google.com/drive/abc",
      "https://mybinder.org/v2/gh/ada/nb/HEAD",
      "https://deepnote.com/workspace/abc",
      "https://www.kaggle.com/code/ada/notebook",
      "https://jupyter.org/try-jupyter/lab",
      "https://leetcode.com/submissions/detail/1",
      "https://www.hackerrank.com/challenges/foo",
      "https://codeforces.com/contest/1/submission/2",
      "https://www.codewars.com/kata/abc",
      "https://atcoder.jp/contests/abc001",
      "https://exercism.org/tracks/rust/exercises/hello",
    ];
    for (const demoUrl of disallowedUrls) {
      const base = makeProject();
      const [res] = await runChecks({
        checks: [demoHostCheck],
        project: makeProject({ ship: { ...base.ship, demoUrl } }),
        program: "p",
        repo: null,
      });
      expect(res?.status).toBe("fail");
    }

    // Video demoUrl warns instead of passing outright.
    const videoBase = makeProject();
    const [videoRes] = await runChecks({
      checks: [demoHostCheck],
      project: makeProject({ ship: { ...videoBase.ship, demoUrl: "https://youtu.be/dQw4w9WgXcQ" } }),
      program: "p",
      repo: null,
    });
    expect(videoRes?.status).toBe("warn");
    expect(videoRes?.summary).toContain("video link");

    // Source-only GitHub release (0 assets) fails.
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ tag_name: "v1.0", html_url: "https://github.com/ada/empty/releases/tag/v1.0", assets: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;

    const relBase = makeProject();
    const [emptyRelRes] = await runChecks({
      checks: [demoHostCheck],
      project: makeProject({
        ship: {
          ...relBase.ship,
          repoUrl: "https://github.com/ada/empty",
          demoUrl: "https://github.com/ada/empty/releases/tag/v1.0",
        },
      }),
      program: "p",
      repo: null,
    });
    expect(emptyRelRes?.status).toBe("fail");
    expect(emptyRelRes?.summary).toContain("0 uploaded binary/package assets");

    // GitHub release with an uploaded asset passes.
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ tag_name: "v1.0", assets: [{ name: "tool-linux.tar.gz" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })) as unknown as typeof fetch;

    const [goodRelRes] = await runChecks({
      checks: [demoHostCheck],
      project: makeProject({
        ship: {
          ...relBase.ship,
          repoUrl: "https://github.com/ada/tool",
          demoUrl: "https://github.com/ada/tool/releases/tag/v1.0",
        },
      }),
      program: "p",
      repo: null,
    });
    expect(goodRelRes?.status).toBe("pass");
  });

  test("block-coding fails on Scratch files/URLs and passes on normal repos", async () => {
    const sbDir = await makeTempDir();
    await initGitRepo(sbDir);
    await writeFile(path.join(sbDir, "game.sb3"), "PK\x03\x04", "utf8");
    await runGit(["add", "game.sb3"], { cwd: sbDir });
    await runGit(["commit", "-m", "add scratch project"], { cwd: sbDir });

    const [sbRes] = await runChecks({
      checks: [blockCodingCheck],
      project: makeProject(),
      program: "p",
      repo: await openLocalRepo(sbDir),
    });
    expect(sbRes?.status).toBe("fail");
    expect(sbRes?.severity).toBe("blocker");
    expect(sbRes?.summary).toContain("game.sb3");

    const okDir = await makeTempDir();
    await initGitRepo(okDir);
    await writeFile(path.join(okDir, "main.ts"), "export const x = 1;\n", "utf8");
    await runGit(["add", "main.ts"], { cwd: okDir });
    await runGit(["commit", "-m", "init"], { cwd: okDir });

    const okRepo = await openLocalRepo(okDir);
    const [okRes] = await runChecks({
      checks: [blockCodingCheck],
      project: makeProject(),
      program: "p",
      repo: okRepo,
    });
    expect(okRes?.status).toBe("pass");

    const base = makeProject();
    const [scratchUrlRes] = await runChecks({
      checks: [blockCodingCheck],
      project: makeProject({ ship: { ...base.ship, demoUrl: "https://scratch.mit.edu/projects/12345" } }),
      program: "p",
      repo: okRepo,
    });
    expect(scratchUrlRes?.status).toBe("fail");
  });

  test("readme-links caps external probes at 10 and deprioritizes badge hosts", async () => {
    const dir = await makeTempDir();
    await initGitRepo(dir);
    const lines = [
      "![badge1](https://img.shields.io/badge/a-1-blue)",
      "![badge2](https://img.shields.io/badge/b-2-green)",
      "![badge3](https://badgen.net/npm/v/test)",
      ...Array.from({ length: 10 }, (_, i) => `[Doc ${i}](https://docs.example.com/page-${i})`),
    ];
    await writeFile(path.join(dir, "README.md"), lines.join("\n"), "utf8");
    await runGit(["add", "README.md"], { cwd: dir });
    await runGit(["commit", "-m", "readme"], { cwd: dir });

    const seen: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      seen.push(String(input));
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;

    const [res] = await runChecks({
      checks: [readmeLinksCheck],
      project: makeProject(),
      program: "p",
      repo: await openLocalRepo(dir),
    });
    expect(res?.status).toBe("pass");
    expect(seen.length).toBe(10);
    expect(seen.every((u) => u.startsWith("https://docs.example.com/"))).toBe(true);
  });
});
