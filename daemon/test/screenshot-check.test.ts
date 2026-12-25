import { afterEach, describe, expect, test } from "bun:test";
import type { AriProject } from "@ash/shared";
import { checksRequireDecisions, runChecks } from "../src/checks/runner";
import { screenshotShowsProgramCheck } from "../src/checks/static/screenshot-shows-program";
import type { DecisionClient } from "../src/decisions/types";

const PNG_1X1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function makeProject(thumbnailUrl: string | null): AriProject {
  return {
    ship: {
      id: "sub_1",
      projectId: "proj_1",
      title: "Demo App",
      description: "A cool app",
      author: "Ada",
      authorSlackId: null,
      status: "pending",
      ingestVersion: 1,
      version: 1,
      track: "software",
      repoUrl: "https://github.com/ada/demo-app",
      extraRepoUrls: [],
      demoUrl: null,
      thumbnailUrl,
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

function fakeDecisionClient(noul: number, choice: string, choiceConfidence: number): DecisionClient {
  return {
    provider: "jev",
    endpoint: "https://mock.local/systemone",
    model: "jev-latest",
    async decide() {
      return {
        provider: "jev",
        model: "jev-1.16.0",
        answers: {
          shows_working_program: { type: "noul", noul, confidence: Math.max(noul, 1 - noul) },
          image_kind: {
            type: "choice",
            choice,
            confidence: choiceConfidence,
            probabilities: { [choice]: choiceConfidence },
          },
        },
      };
    },
  };
}

function stubImageFetch() {
  globalThis.fetch = (async () =>
    new Response(PNG_1X1, {
      status: 200,
      headers: { "content-type": "image/png" },
    })) as unknown as typeof fetch;
}

describe("checks/static/screenshot-shows-program", () => {
  test("checksRequireDecisions returns true via optionalRequires", () => {
    expect(checksRequireDecisions([screenshotShowsProgramCheck])).toBe(true);
  });

  test("auto-skips when no decision client is configured", async () => {
    const [res] = await runChecks({
      checks: [screenshotShowsProgramCheck],
      project: makeProject("https://cdn.example.com/shot.png"),
      program: "p",
      repo: null,
      decisions: null,
      decisionsReason: "Skipped: unconfigured",
    });
    expect(res?.status).toBe("skip");
    expect(res?.summary).toBe("Skipped: unconfigured");
    expect(res?.severity).toBe("blocker");
  });

  test("skips when thumbnailUrl is missing", async () => {
    const [res] = await runChecks({
      checks: [screenshotShowsProgramCheck],
      project: makeProject(null),
      program: "p",
      repo: null,
      decisions: fakeDecisionClient(0.95, "working_program", 0.95),
    });
    expect(res?.status).toBe("skip");
  });

  test("evaluates pass, fail, and warn thresholds correctly", async () => {
    stubImageFetch();

    const [passRes] = await runChecks({
      checks: [screenshotShowsProgramCheck],
      project: makeProject("https://cdn.example.com/pass.png"),
      program: "p",
      repo: null,
      decisions: fakeDecisionClient(0.9, "working_program", 0.85),
    });
    expect(passRes?.status).toBe("pass");

    const [failNoul] = await runChecks({
      checks: [screenshotShowsProgramCheck],
      project: makeProject("https://cdn.example.com/code.png"),
      program: "p",
      repo: null,
      decisions: fakeDecisionClient(0.2, "code_only", 0.6),
    });
    expect(failNoul?.status).toBe("fail");

    const [failChoice] = await runChecks({
      checks: [screenshotShowsProgramCheck],
      project: makeProject("https://cdn.example.com/logo.png"),
      program: "p",
      repo: null,
      decisions: fakeDecisionClient(0.55, "logo_or_branding", 0.82),
    });
    expect(failChoice?.status).toBe("fail");

    const [warnGray] = await runChecks({
      checks: [screenshotShowsProgramCheck],
      project: makeProject("https://cdn.example.com/meh.png"),
      program: "p",
      repo: null,
      decisions: fakeDecisionClient(0.55, "working_program", 0.55),
    });
    expect(warnGray?.status).toBe("warn");
  });

  test("statically fails non-image and animated extensions even without a decision client", async () => {
    for (const url of [
      "https://cdn.example.com/demo.mp4",
      "https://cdn.example.com/loop.gif",
      "https://cdn.example.com/anim.apng",
      "https://cdn.example.com/doc.pdf",
    ]) {
      const [res] = await runChecks({
        checks: [screenshotShowsProgramCheck],
        project: makeProject(url),
        program: "p",
        repo: null,
        decisions: null,
      });
      expect(res?.status).toBe("fail");
      expect(res?.severity).toBe("blocker");
    }
  });

  test("fails IMAGE_INVALID responses and animated GIF MIME types before calling decisions", async () => {
    let decideCalls = 0;
    const countingClient: DecisionClient = {
      provider: "jev",
      endpoint: "https://mock.local/systemone",
      model: "jev-latest",
      async decide() {
        decideCalls += 1;
        return {
          provider: "jev",
          model: "jev-1.16.0",
          answers: {},
        };
      },
    };

    globalThis.fetch = (async () =>
      new Response("<html>not an image</html>", {
        status: 200,
        headers: { "content-type": "text/html" },
      })) as unknown as typeof fetch;

    const [htmlRes] = await runChecks({
      checks: [screenshotShowsProgramCheck],
      project: makeProject("https://cdn.example.com/not-image"),
      program: "p",
      repo: null,
      decisions: countingClient,
    });
    expect(htmlRes?.status).toBe("fail");
    expect(decideCalls).toBe(0);

    const gif1x1 = new Uint8Array([
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
      0x00, 0x00, 0x00, 0xff, 0xff, 0xff, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00,
      0x01, 0x00, 0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b,
    ]);
    globalThis.fetch = (async () =>
      new Response(gif1x1, {
        status: 200,
        headers: { "content-type": "image/gif" },
      })) as unknown as typeof fetch;

    const [gifRes] = await runChecks({
      checks: [screenshotShowsProgramCheck],
      project: makeProject("https://cdn.example.com/extensionless-gif"),
      program: "p",
      repo: null,
      decisions: countingClient,
    });
    expect(gifRes?.status).toBe("fail");
    expect(gifRes?.summary).toContain("GIF");
    expect(decideCalls).toBe(0);
  });
});
