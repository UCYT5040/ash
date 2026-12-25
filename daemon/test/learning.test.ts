import { describe, expect, test } from "bun:test";
import type {
  AriProgramReviewed,
  AriProject,
  AuditBundle,
  GlobalCheckReportCreate,
  ReviewEditLog,
  ReviewerComment,
  ReviewerStyleProfile,
} from "@ash/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createAshMcpServer } from "../src/acp/mcp-server";
import { createSqliteAcpStore } from "../src/acp/store";
import {
  buildDeterministicRejectionReviewPrompt,
  buildTriagePrompt,
  formatStyleProfileForPrompt,
} from "../src/acp/triage";
import { createSqliteAuditStore } from "../src/audit/sqlite-store";
import type { AriAdapter } from "../src/ari/adapter";
import { normalizeHorizonsCookie } from "../src/config/credentials";
import { HorizonsAdapter, HorizonsAuthError } from "../src/horizons/adapter";
import {
  buildEditAnalysisPrompt,
  buildStyleAnalysisPrompt,
  selectCuratedExamples,
} from "../src/learning/analyzer";
import {
  computeSampleStats,
  sampleAriPastReviews,
  sampleHorizonsPastReviews,
  type SampledPastReview,
} from "../src/learning/sampler";
import { createSqliteBrowserScriptStore } from "../src/runner/browser-scripts";

function makeMockFetch(handlers: Record<string, () => Response>): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const pathname = new URL(url).pathname;
    const fn = handlers[pathname];
    if (!fn) {
      return new Response("Not found", { status: 404 });
    }
    return fn();
  }) as typeof fetch;
}

function makeFakeProject(): AriProject {
  return {
    ship: {
      id: "sub_1",
      projectId: "proj_1",
      title: "Sample App",
      description: "Test description",
      author: "Ada",
      authorSlackId: null,
      status: "pending",
      ingestVersion: 1,
      version: 1,
      track: "software",
      repoUrl: "https://github.com/example/sample",
      extraRepoUrls: [],
      demoUrl: "https://sample.vercel.app",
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
      hackatimeSeconds: 7200,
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
      ship: { hackatimeSeconds: 7200, afterLastCommitSeconds: 0, programSeconds: 0 },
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

describe("horizons cookie & adapter", () => {
  test("normalizeHorizonsCookie wraps bare values as sessionId=<value>", () => {
    expect(normalizeHorizonsCookie("abc123")).toBe("sessionId=abc123");
    expect(normalizeHorizonsCookie("sessionId=xyz")).toBe("sessionId=xyz");
    expect(normalizeHorizonsCookie('sessionId:"xyz"')).toBe("sessionId=xyz");
    expect(normalizeHorizonsCookie("Cookie: sessionId=qwe")).toBe("sessionId=qwe");
  });

  test("HorizonsAdapter verifies session, rejects 401/HTML, and samples mineOnly reviews without tech features", async () => {
    const adapter = new HorizonsAdapter({
      baseUrl: "https://horizons.test",
      cookie: "sessionId=tok",
      fetch: makeMockFetch({
        "/api/user/auth/me": () =>
          Response.json({ userId: 42, email: "rev@hackclub.com", firstName: "Ada", lastName: "L", roles: ["reviewer"] }),
        "/api/reviewer/past-reviews": () =>
          Response.json({
            currentReviewerId: 42,
            reviews: [
              { submissionId: 101, projectId: 1, projectTitle: "My Approval", approvalStatus: "approved", reviewPassed: true, reviewerId: "42", approvedHours: 4, hackatimeHours: 4 },
              { submissionId: 102, projectId: 2, projectTitle: "My Reject", approvalStatus: "rejected", reviewPassed: false, reviewerId: "42", approvedHours: 0, hackatimeHours: 3 },
              { submissionId: 103, projectId: 3, projectTitle: "Other Reviewer", approvalStatus: "approved", reviewPassed: true, reviewerId: "99", approvedHours: 5, hackatimeHours: 5 },
            ],
          }),
        "/api/reviewer/submissions/101": () =>
          Response.json({
            submissionId: 101,
            projectId: 1,
            approvalStatus: "approved",
            reviewPassed: true,
            approvedHours: 4,
            hackatimeHours: 4,
            reviewerAnalysis: "Tested locally on Linux, solid commits every 30m, all 4h approved.",
            userFeedback: "Hey! Nice build, works great.",
            project: { projectTitle: "My Approval", projectType: "web" },
          }),
        "/api/reviewer/submissions/102": () =>
          Response.json({
            submissionId: 102,
            projectId: 2,
            approvalStatus: "rejected",
            reviewPassed: false,
            approvedHours: 0,
            hackatimeHours: 3,
            reviewerAnalysis: "Demo link returned 404 when tested.",
            userFeedback: "Hi! Please fix the demo link and reship — excited to see it!",
            project: { projectTitle: "My Reject", projectType: "web" },
          }),
      }),
    });

    const me = await adapter.verifySession();
    expect(me.userId).toBe(42);
    expect(me.name).toBe("Ada L");

    const samples = await sampleHorizonsPastReviews(adapter, { limit: 10, mineOnly: true });
    expect(samples).toHaveLength(2);
    expect(samples.every((s) => s.technicalFeatures === null)).toBe(true);
    expect(samples.map((s) => s.decision).sort()).toEqual(["approved", "rejected"]);

    const htmlAdapter = new HorizonsAdapter({
      baseUrl: "https://horizons.test",
      cookie: "sessionId=bad",
      fetch: makeMockFetch({
        "/api/user/auth/me": () =>
          new Response("<html>login</html>", { headers: { "content-type": "text/html" } }),
      }),
    });
    await expect(htmlAdapter.verifySession()).rejects.toBeInstanceOf(HorizonsAuthError);
  });
});

describe("sampleAriPastReviews", () => {
  function makeRecorded(overrides: Partial<NonNullable<AriProject["recorded"]>> = {}): NonNullable<AriProject["recorded"]> {
    return {
      reviewId: "rev_1",
      decision: "approved",
      settlementVersion: 1,
      timeModel: "seconds",
      madeByViewer: true,
      reviewerName: "Ada Lovelace",
      earlierInputs: null,
      decidedAt: "2026-12-24T00:00:00.000Z",
      when: "1h",
      approvedSeconds: 7200,
      reported: {
        approvedSeconds: 7200,
        breakdown: { hackatime: 7200, journals: 0, lapse: 0, program: 0 },
        people: {},
      },
      note: "Nice work!",
      audit: "Solid build, tested on Linux, all 2h approved.",
      technicalFeatures: "Rust CLI with clap.",
      deflationReason: "",
      adjustments: {},
      deflateSeconds: null,
      collaboratorDeflates: {},
      collaboratorNotes: {},
      fieldValues: {},
      checks: [],
      fixChecks: [],
      ...overrides,
    };
  }

  function makeReviewedRow(overrides: Partial<AriProgramReviewed["rows"][number]> = {}): AriProgramReviewed["rows"][number] {
    return {
      id: "sub_a",
      title: "App A",
      author: "Maker",
      authorSlackId: null,
      color: "#338eda",
      approvedSeconds: 3600,
      status: "approved",
      track: "software",
      thumb: null,
      reviewerName: "Ada Lovelace",
      reviewerColor: "#000000",
      reviewerSlackId: "U_ADA",
      when: "1h",
      ...overrides,
    };
  }

  test("queries approved, changes, and rejected separately, skips System rows, and harvests matching pastReviews", async () => {
    const queriedDecisions: Array<string[] | undefined> = [];
    const approvedRows = Array.from({ length: 12 }, (_, i) =>
      makeReviewedRow({ id: `app_${i}`, title: `Approved ${i}`, status: "approved" }),
    );
    const changesRows = [
      makeReviewedRow({ id: "chg_1", title: "Changes 1", status: "changes" }),
    ];
    const rejectedRows = [
      makeReviewedRow({ id: "sys_1", title: "System Reject", status: "rejected", reviewerName: "System", reviewerSlackId: null }),
      makeReviewedRow({ id: "rej_1", title: "Reject 1", status: "rejected" }),
    ];

    const projects: Record<string, AriProject> = {};
    for (let i = 0; i < 12; i++) {
      const p = makeFakeProject();
      p.ship.id = `app_${i}`;
      p.ship.title = `Approved ${i}`;
      p.recorded = makeRecorded({ reviewId: `rev_app_${i}`, decision: "approved" });
      if (i === 0) {
        p.pastReviews = [
          {
            reviewId: "pr_dup",
            shipId: "app_0",
            version: 1,
            decision: "changes",
            reviewerName: "Ada Lovelace",
            reviewerColor: "#000",
            reviewerSlackId: "U_ADA",
            createdAt: "2026-12-20T00:00:00.000Z",
            when: "4d",
            approvedSeconds: 0,
            note: "Hi! Please update your screenshot.",
            audit: "bad screenshot",
            collaboratorNotes: [],
          },
          {
            reviewId: "pr_sys",
            shipId: "app_0",
            version: 1,
            decision: "rejected",
            reviewerName: "System",
            reviewerColor: "#000",
            reviewerSlackId: null,
            createdAt: "2026-12-19T00:00:00.000Z",
            when: "5d",
            approvedSeconds: 0,
            note: "Auto-rejected",
            audit: "Auto-rejected: 404",
            collaboratorNotes: [],
          },
          {
            reviewId: "pr_other",
            shipId: "app_0",
            version: 1,
            decision: "changes",
            reviewerName: "Other Reviewer",
            reviewerColor: "#000",
            reviewerSlackId: "U_OTHER",
            createdAt: "2026-12-18T00:00:00.000Z",
            when: "6d",
            approvedSeconds: 0,
            note: "Other note",
            audit: "ai readme",
            collaboratorNotes: [],
          },
        ];
      }
      if (i === 1) {
        // Duplicate reviewId across projects should be deduped.
        p.pastReviews = [
          {
            reviewId: "pr_dup",
            shipId: "app_1",
            version: 1,
            decision: "changes",
            reviewerName: "Ada Lovelace",
            reviewerColor: "#000",
            reviewerSlackId: "U_ADA",
            createdAt: "2026-12-20T00:00:00.000Z",
            when: "4d",
            approvedSeconds: 0,
            note: "Hi! Please update your screenshot.",
            audit: "bad screenshot",
            collaboratorNotes: [],
          },
        ];
      }
      projects[`app_${i}`] = p;
    }

    const chgProj = makeFakeProject();
    chgProj.ship.id = "chg_1";
    chgProj.ship.title = "Changes 1";
    chgProj.recorded = makeRecorded({
      reviewId: "rev_chg_1",
      decision: "changes",
      audit: "ai readme",
      note: "Please rewrite your README by hand!",
      technicalFeatures: "",
    });
    projects["chg_1"] = chgProj;

    const rejProj = makeFakeProject();
    rejProj.ship.id = "rej_1";
    rejProj.ship.title = "Reject 1";
    rejProj.recorded = makeRecorded({
      reviewId: "rev_rej_1",
      decision: "rejected",
      audit: "slop :/",
      note: "Too much AI for Phantom.",
      technicalFeatures: "",
    });
    projects["rej_1"] = rejProj;

    const mockAdapter = {
      async getCurrentUser() {
        return { id: "u1", name: "Ada Lovelace", slackId: "U_ADA" };
      },
      async getReviewed(_program: string, opts: { page?: number; decisions?: string[] } = {}) {
        queriedDecisions.push(opts.decisions);
        const page = opts.page ?? 1;
        if (page > 1) {
          return { rows: [], total: 0, page, track: null, decisions: [], tallies: [] };
        }
        const dec = opts.decisions?.[0];
        const rows =
          dec === "approved"
            ? approvedRows
            : dec === "changes"
              ? changesRows
              : dec === "rejected"
                ? rejectedRows
                : [];
        return { rows, total: rows.length, page, track: null, decisions: [], tallies: [] };
      },
      async getProject(_program: string, id: string) {
        const found = projects[id];
        if (!found) throw new Error(`Missing project ${id}`);
        return found;
      },
    } as unknown as AriAdapter;

    const samples = await sampleAriPastReviews(mockAdapter, {
      programs: ["phantom"],
      limit: 6,
      mineOnly: true,
    });

    expect(queriedDecisions).toContainEqual(["approved"]);
    expect(queriedDecisions).toContainEqual(["changes"]);
    expect(queriedDecisions).toContainEqual(["rejected"]);
    expect(samples.length).toBeLessThanOrEqual(6);
    expect(samples.some((s) => s.decision === "rejected" && s.justification === "slop :/")).toBe(true);
    expect(samples.some((s) => s.decision === "changes" && s.justification === "ai readme")).toBe(true);
    expect(samples.some((s) => s.id.includes("sys_1"))).toBe(false);

    // Ensure non-mine/system pastReviews excluded and pastReviews harvested when limit has room
    const widerSamples = await sampleAriPastReviews(mockAdapter, {
      programs: ["phantom"],
      limit: 12,
      mineOnly: true,
    });
    const harvested = widerSamples.filter((s) => s.id.includes("#pr_dup"));
    expect(harvested).toHaveLength(1);
    expect(harvested[0]?.justification).toBe("bad screenshot");
    expect(widerSamples.some((s) => s.id.includes("#pr_sys"))).toBe(false);
    expect(widerSamples.some((s) => s.id.includes("#pr_other"))).toBe(false);

    // With mineOnly: false, System rows must still be skipped
    const allSamples = await sampleAriPastReviews(mockAdapter, {
      programs: ["phantom"],
      limit: 12,
      mineOnly: false,
    });
    expect(allSamples.some((s) => s.id.includes("sys_1"))).toBe(false);
    expect(allSamples.some((s) => s.id.includes("#pr_sys"))).toBe(false);
    expect(allSamples.some((s) => s.id.includes("#pr_other"))).toBe(true);
  });
});

describe("learning/analyzer & triage prompt injection", () => {
  test("computes stats, excludes Horizons from technicalFeatures examples, and injects guide + style into triage prompt", () => {
    const samples: SampledPastReview[] = [
      {
        source: "ari",
        id: "p/1",
        projectTitle: "Ari App",
        decision: "approved",
        approvedHours: 5,
        trackedHours: 5,
        justification: "Built a CLI task manager and tested it on Linux with clean commit pacing.",
        technicalFeatures: "Rust CLI using clap and SQLite for local task persistence.",
        makerNote: "Super clean tool — all 5 hours approved!",
      },
      {
        source: "ari",
        id: "p/2",
        projectTitle: "Ari Reject",
        decision: "rejected",
        approvedHours: 0,
        trackedHours: 3,
        justification: "slop :/",
        technicalFeatures: null,
        makerNote: "Unfortunately we cannot accept this right now.",
      },
      {
        source: "horizons",
        id: "200",
        projectTitle: "Horizons Reject",
        decision: "rejected",
        approvedHours: 0,
        trackedHours: 2,
        justification: "Missing working demo video.",
        technicalFeatures: null,
        makerNote: "Hi! Add a quick demo video showing it working and reship.",
      },
    ];

    const stats = computeSampleStats(samples);
    expect(stats.ariCount).toBe(2);
    expect(stats.horizonsCount).toBe(1);
    expect(stats.totalCount).toBe(3);
    expect(stats.avgJustificationWords).toBe(14);
    expect(stats.avgRejectionAuditWords).toBe(3);
    expect(stats.avgTechFeaturesWords).toBeGreaterThan(0);

    const examples = selectCuratedExamples(samples);
    const techExamples = examples.filter((e) => e.kind === "technicalFeatures");
    expect(techExamples).toHaveLength(1);
    expect(techExamples[0]?.source).toBe("ari");
    const rejectionAuditExamples = examples.filter((e) => e.kind === "rejectionAudit");
    expect(rejectionAuditExamples.some((e) => e.text === "slop :/")).toBe(true);

    const analysisPrompt = buildStyleAnalysisPrompt(samples, stats);
    expect(analysisPrompt).toContain("Horizons submissions do NOT have Technical Features");
    expect(analysisPrompt).toContain("rejectionAudit=3");
    expect(analysisPrompt).toContain("rejectionAuditStyle");
    expect(analysisPrompt).toContain("Internal Audit Note (rejected): slop :/");
    expect(analysisPrompt).toContain("Ari App");

    const styleProfile: ReviewerStyleProfile = {
      overallSummary: "Warm, concise, evidence-driven.",
      mannerisms: ["Opens maker notes with 'Super clean'"],
      justificationStyle: "Compact sentences ending with explicit approved hours.",
      rejectionAuditStyle: "Ultra-brief shorthand like 'bad screenshot' or 'slop :/'.",
      technicalFeaturesStyle: "Stack + 1 sentence capability summary.",
      makerNoteStyle: "Encouraging and casual.",
      rejectMessageStyle: "Direct actionable fix + warm closing.",
      examples,
      stats,
      sourcesUsed: ["ari", "horizons"],
      updatedAt: "2026-12-24T00:00:00.000Z",
    };

    const formattedStyle = formatStyleProfileForPrompt(styleProfile);
    expect(formattedStyle).toContain("Rejection / changes internal audit style");
    expect(formattedStyle).toContain("Ultra-brief shorthand like 'bad screenshot' or 'slop :/'.");

    const audit: AuditBundle = {
      projectId: "sub_1",
      programSlug: "prog_1",
      commitSha: "abc1234",
      auditedAt: "2026-12-24T00:00:00.000Z",
      auditedBy: "ash",
      sandboxMode: "container",
      checks: [],
      demoRecipe: null,
      artifacts: [],
    };

    const promptProject = makeFakeProject();
    promptProject.hours.lapseSeconds = 1800;
    promptProject.hours.devlogSeconds = 900;
    promptProject.evidence.clips = [
      {
        id: "clip_1",
        at: "2026-12-24T00:00:00.000Z",
        when: "2h",
        lengthSeconds: 1800,
        note: "Building level editor",
        url: "https://lapse.hackclub.com/timelapse/clip_1",
        thumbnailUrl: null,
        makerId: "m1",
        makerName: "Ada",
      },
    ];
    promptProject.evidence.devlogs = [
      {
        id: "dev_1",
        at: "2026-12-24T00:00:00.000Z",
        when: "1h",
        seconds: 900,
        text: "A".repeat(700),
        hasImage: false,
        markdown: "B".repeat(700),
        makerId: "m1",
        makerName: "Ada",
      },
    ];

    const prompt = buildTriagePrompt({
      programSlug: "prog_1",
      programName: "PHANTOM",
      project: {
        ...promptProject,
        automaticCutNotes: [
          "30m was deflated by Fraud Squad after inspecting the fraud details. Their reason: ai typing",
        ],
      },
      audit,
      demoRecipe: null,
      runnerBackend: "podman",
      reviewGuide: "# Custom Program Guide\nAlways mention testing platform.",
      styleProfile,
      reviewerComments: [
        {
          commentId: "c1",
          programSlug: "prog_1",
          projectId: "sub_1",
          authorReviewerId: "U_REV",
          authorName: "Ada",
          body: "Maker mentioned on Slack they had to rename the repo.",
          createdAt: "2026-12-25T00:00:00.000Z",
          updatedAt: "2026-12-25T00:00:00.000Z",
        },
      ],
    });
    expect(prompt).toContain("# Custom Program Guide");
    expect(prompt).toContain("Reviewer Writing Style Profile");
    expect(prompt).toContain("Warm, concise, evidence-driven.");
    expect(prompt).toContain("Ultra-brief shorthand like 'bad screenshot' or 'slop :/'.");
    expect(prompt).toContain("leave empty (`\"\"`) unless specifically needed");
    expect(prompt).toContain("Opens maker notes with 'Super clean'");
    expect(prompt).toContain("report_static_check_gap");
    expect(prompt).toContain("Internal ASH Reviewer Comments (never submitted to Ari)");
    expect(prompt).toContain("Maker mentioned on Slack they had to rename the repo.");
    expect(prompt).toContain("30m Lapses (1 clip(s))");
    expect(prompt).toContain("15m devlogs");
    expect(prompt).toContain("ALL 10 ACP checks");
    expect(prompt).toContain('"PHANTOM" (id: prog_1)');
    expect(prompt).toContain("NOT a separate YSWS program");
    expect(prompt).toContain("NOT evidence of double-dipping");
    expect(prompt).toContain("Ari prefilled deflation reason");
    expect(prompt).toContain("Their reason: ai typing");
    expect(prompt).toContain("optional (leave empty/omitted) if `0h` were deflated");

    const detPrompt = buildDeterministicRejectionReviewPrompt({
      programSlug: "prog_1",
      project: makeFakeProject(),
      audit,
      failedBlockingChecks: [],
      deterministicRejection: {
        recommendationId: "rec_det",
        projectId: "sub_1",
        programSlug: "prog_1",
        commitSha: "abc1234",
        sessionId: "deterministic",
        source: "deterministic",
        createdAt: "2026-12-25T00:00:00.000Z",
        decision: "rejected",
        summary: "Blocked",
        draftNote: "Hi,\n- Please add a README!\nFix and reship!",
        demoExpectation: "unknown",
        flagDispositions: [],
      },
      runnerBackend: null,
      reviewerComments: [
        {
          commentId: "c2",
          programSlug: "prog_1",
          projectId: "sub_1",
          authorReviewerId: "U_REV",
          authorName: "Ada",
          body: "README is actually in docs/README.md.",
          createdAt: "2026-12-25T00:00:00.000Z",
          updatedAt: "2026-12-25T00:00:00.000Z",
        },
      ],
    });
    expect(detPrompt).toContain("never submitted to Ari");
    expect(detPrompt).toContain("README is actually in docs/README.md.");

    const edit: ReviewEditLog = {
      editId: "ed_1",
      programSlug: "prog_1",
      projectId: "sub_1",
      recommendationId: "rec_1",
      reviewerId: "U_ME",
      baselineSource: "acp",
      before: {
        decision: "approved",
        note: "Congratulations on completing your submission!",
        audit: "AI verbose audit",
        technicalFeatures: "Stack",
        deflateSeconds: null,
        deflationReason: "",
      },
      after: {
        decision: "approved",
        note: "Nice work, works great!",
        audit: "Short human audit",
        technicalFeatures: "Stack",
        deflateSeconds: null,
        deflationReason: "",
      },
      changedFields: ["note", "audit"],
      editCount: 2,
      firstEditedAt: "2026-12-24T00:00:00.000Z",
      lastEditedAt: "2026-12-24T00:04:00.000Z",
      analyzedAt: null,
    };
    const editPrompt = buildEditAnalysisPrompt(styleProfile, [edit]);
    expect(editPrompt).toContain("Congratulations on completing your submission!");
    expect(editPrompt).toContain("Nice work, works great!");
    expect(editPrompt).toContain("2 save(s) grouped");
    expect(editPrompt).toContain("rejectionAuditStyle");
    expect(editPrompt).toContain("Ultra-brief shorthand like 'bad screenshot' or 'slop :/'.");
  });

  test("report_static_check_gap MCP tool posts to coordinator and logs to session transcript", async () => {
    const auditStore = createSqliteAuditStore(":memory:");
    const acpStore = createSqliteAcpStore(":memory:");
    const browserScriptStore = createSqliteBrowserScriptStore(":memory:");
    const captured: GlobalCheckReportCreate[] = [];

    const projectWithLapses = makeFakeProject();
    projectWithLapses.evidence.clips = [
      {
        id: "clip_1",
        at: "2026-12-24T00:00:00.000Z",
        when: "2h",
        lengthSeconds: 1200,
        note: "Working on shaders",
        url: "https://lapse.hackclub.com/timelapse/clip_1",
        thumbnailUrl: null,
        makerId: "m1",
        makerName: "Ada",
      },
    ];
    projectWithLapses.evidence.devlogs = [
      {
        id: "dev_1",
        at: "2026-12-24T00:00:00.000Z",
        when: "1h",
        seconds: 600,
        text: "D".repeat(700),
        hasImage: false,
        markdown: "M".repeat(700),
        makerId: "m1",
        makerName: "Ada",
      },
    ];

    const mcpServer = createAshMcpServer({
      programSlug: "phantom",
      projectId: "sub_9",
      sessionId: "sess_9",
      commitSha: "deadbeef",
      project: projectWithLapses,
      repo: null,
      runner: null,
      auditStore,
      acpStore,
      browserScriptStore,
      coordinatorClient: {
        async createGlobalCheckReport(input) {
          captured.push(input);
          return {
            ...input,
            reportId: "rep_1",
            reportedByReviewerId: "U_ME",
            status: "open",
            resolutionNote: null,
            resolvedByReviewerId: null,
            resolvedAt: null,
            createdAt: "2026-12-25T00:00:00.000Z",
            updatedAt: "2026-12-25T00:00:00.000Z",
          };
        },
        async listReviewerComments(): Promise<ReviewerComment[]> {
          return [
            {
              commentId: "c_mcp_1",
              programSlug: "phantom",
              projectId: "sub_9",
              authorReviewerId: "U_REV",
              authorName: "Ada",
              body: "Check the v2 branch if main looks empty.",
              createdAt: "2026-12-25T00:00:00.000Z",
              updatedAt: "2026-12-25T00:00:00.000Z",
            },
          ];
        },
      },
    });

    const projectWithCut = makeFakeProject();
    projectWithCut.automaticCutNotes = [
      "1h was deflated by Fraud Squad after inspecting the fraud details. Their reason: a bit off",
    ];
    projectWithCut.deductionLabel = "Fraud Squad";
    projectWithCut.settlementEvidence.deductionsSeconds = { fs_1: 3600 };

    const mcpServerCut = createAshMcpServer({
      programSlug: "phantom",
      programName: "PHANTOM",
      projectId: "sub_cut",
      sessionId: "sess_cut",
      commitSha: "deadbeef",
      project: projectWithCut,
      repo: null,
      runner: null,
      auditStore,
      acpStore,
      browserScriptStore,
    });
    const [cutClientT, cutServerT] = InMemoryTransport.createLinkedPair();
    const cutClient = new Client({ name: "ash-test-cut", version: "0.0.0" });
    try {
      await Promise.all([mcpServerCut.connect(cutServerT), cutClient.connect(cutClientT)]);
      const cutCtxRes = await cutClient.callTool({ name: "get_submission_context", arguments: {} });
      const cutCtx = JSON.parse(
        (cutCtxRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "{}",
      ) as {
        programName: string | null;
        platformNote: string;
        project: {
          automaticCutNotes: string[];
          prefilledDeflationReason: string;
        };
      };
      expect(cutCtx.programName).toBe("PHANTOM");
      expect(cutCtx.platformNote).toContain("NOT a separate YSWS program");
      expect(cutCtx.project.automaticCutNotes).toHaveLength(1);
      expect(cutCtx.project.prefilledDeflationReason).toContain("Their reason: a bit off");

      const recRes = await cutClient.callTool({
        name: "submit_recommendation",
        arguments: {
          decision: "approved",
          summary: "Solid project, FS cut kept.",
          draftNote: "Nice work!",
          demoExpectation: "works",
          flagDispositions: [],
        },
      });
      const recParsed = JSON.parse(
        (recRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "{}",
      ) as { recommendation: { deflationReason?: string } };
      expect(recParsed.recommendation.deflationReason).toBe(
        "1h was deflated by Fraud Squad after inspecting the fraud details. Their reason: a bit off",
      );

      // Rejections/changes must drop custom ACP deflations and keep Ari defaults only.
      const rejRes = await cutClient.callTool({
        name: "submit_recommendation",
        arguments: {
          decision: "rejected",
          summary: "Rejected project",
          draftNote: "Sorry!",
          deflateSeconds: 9999,
          deflationReason: "custom ACP deflation should be ignored",
          demoExpectation: "broken",
          flagDispositions: [],
        },
      });
      const rejParsed = JSON.parse(
        (rejRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "{}",
      ) as { recommendation: { deflateSeconds?: number; deflationReason?: string } };
      expect(rejParsed.recommendation.deflateSeconds).toBeUndefined();
      expect(rejParsed.recommendation.deflationReason).toBe(
        "1h was deflated by Fraud Squad after inspecting the fraud details. Their reason: a bit off",
      );
    } finally {
      await cutClient.close();
      await mcpServerCut.close();
    }

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "ash-test", version: "0.0.0" });
    try {
      await Promise.all([mcpServer.connect(serverTransport), client.connect(clientTransport)]);
      const ctxRes = await client.callTool({ name: "get_submission_context", arguments: {} });
      const ctxText = (ctxRes.content as Array<{ type: string; text?: string }>)[0]?.text ?? "{}";
      const ctxParsed = JSON.parse(ctxText) as {
        reviewerComments: ReviewerComment[];
        reviewerCommentsNote: string;
        project: {
          clipsSample: Array<{ id: string; url: string | null }>;
          devlogsSample: Array<{ id: string; text: string; markdown?: string }>;
          lapsesNote: string;
        };
      };
      expect(ctxParsed.reviewerComments).toHaveLength(1);
      expect(ctxParsed.reviewerComments[0]?.body).toBe("Check the v2 branch if main looks empty.");
      expect(ctxParsed.reviewerCommentsNote).toContain("never submitted to Ari");
      expect(ctxParsed.project.clipsSample).toHaveLength(1);
      expect(ctxParsed.project.clipsSample[0]?.url).toBe("https://lapse.hackclub.com/timelapse/clip_1");
      expect(ctxParsed.project.devlogsSample).toHaveLength(1);
      expect(ctxParsed.project.devlogsSample[0]?.text).toHaveLength(500);
      expect(ctxParsed.project.devlogsSample[0]?.markdown).toBeUndefined();
      expect(ctxParsed.project.lapsesNote).toContain("cannot watch Coding Lapse videos");

      const res = await client.callTool({
        name: "report_static_check_gap",
        arguments: {
          title: "Catch empty demo links returning 404",
          category: "missing_check",
          trigger: "human_feedback",
          suggestedCheckId: "demo-host",
          description: "Multiple submissions had live URLs returning HTTP 404 during review.",
          evidence: "HTTP 404 on https://example.vercel.app",
        },
      });
      expect(res.isError).toBeFalsy();
      expect(captured).toHaveLength(1);
      expect(captured[0]?.programSlug).toBe("phantom");
      expect(captured[0]?.projectId).toBe("sub_9");
      expect(captured[0]?.title).toBe("Catch empty demo links returning 404");

      const transcript = acpStore.getTranscript("sess_9");
      expect(transcript.some((t) => t.content.includes("report_static_check_gap"))).toBe(true);
    } finally {
      await client.close();
      await mcpServer.close();
      auditStore.close();
      acpStore.close();
      browserScriptStore.close();
    }
  });
});
