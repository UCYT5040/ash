import { describe, expect, test } from "bun:test";
import type {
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
} from "../src/acp/triage";
import { createSqliteAuditStore } from "../src/audit/sqlite-store";
import { normalizeHorizonsCookie } from "../src/config/credentials";
import { HorizonsAdapter, HorizonsAuthError } from "../src/horizons/adapter";
import {
  buildEditAnalysisPrompt,
  buildStyleAnalysisPrompt,
  selectCuratedExamples,
} from "../src/learning/analyzer";
import {
  computeSampleStats,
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
    expect(stats.ariCount).toBe(1);
    expect(stats.horizonsCount).toBe(1);
    expect(stats.totalCount).toBe(2);
    expect(stats.avgTechFeaturesWords).toBeGreaterThan(0);

    const examples = selectCuratedExamples(samples);
    const techExamples = examples.filter((e) => e.kind === "technicalFeatures");
    expect(techExamples).toHaveLength(1);
    expect(techExamples[0]?.source).toBe("ari");

    const analysisPrompt = buildStyleAnalysisPrompt(samples, stats);
    expect(analysisPrompt).toContain("Horizons submissions do NOT have Technical Features");
    expect(analysisPrompt).toContain("Ari App");

    const styleProfile: ReviewerStyleProfile = {
      overallSummary: "Warm, concise, evidence-driven.",
      mannerisms: ["Opens maker notes with 'Super clean'"],
      justificationStyle: "Compact sentences ending with explicit approved hours.",
      technicalFeaturesStyle: "Stack + 1 sentence capability summary.",
      makerNoteStyle: "Encouraging and casual.",
      rejectMessageStyle: "Direct actionable fix + warm closing.",
      examples,
      stats,
      sourcesUsed: ["ari", "horizons"],
      updatedAt: "2026-12-24T00:00:00.000Z",
    };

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
      project: promptProject,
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
    expect(prompt).toContain("Opens maker notes with 'Super clean'");
    expect(prompt).toContain("report_static_check_gap");
    expect(prompt).toContain("Internal ASH Reviewer Comments (never submitted to Ari)");
    expect(prompt).toContain("Maker mentioned on Slack they had to rename the repo.");
    expect(prompt).toContain("30m Lapses (1 clip(s))");
    expect(prompt).toContain("15m devlogs");
    expect(prompt).toContain("ALL 10 ACP checks");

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
          devlogsSample: Array<{ id: string; text: string; markdown: string }>;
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
      expect(ctxParsed.project.devlogsSample[0]?.markdown).toHaveLength(500);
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
