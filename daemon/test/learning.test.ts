import { describe, expect, test } from "bun:test";
import type { AriProject, AuditBundle, ReviewerStyleProfile } from "@ash/shared";
import { buildTriagePrompt } from "../src/acp/triage";
import { normalizeHorizonsCookie } from "../src/config/credentials";
import { HorizonsAdapter, HorizonsAuthError } from "../src/horizons/adapter";
import { buildStyleAnalysisPrompt, selectCuratedExamples } from "../src/learning/analyzer";
import {
  computeSampleStats,
  sampleHorizonsPastReviews,
  type SampledPastReview,
} from "../src/learning/sampler";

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

    const prompt = buildTriagePrompt({
      programSlug: "prog_1",
      project: makeFakeProject(),
      audit,
      demoRecipe: null,
      runnerBackend: "podman",
      reviewGuide: "# Custom Program Guide\nAlways mention testing platform.",
      styleProfile,
    });
    expect(prompt).toContain("# Custom Program Guide");
    expect(prompt).toContain("Reviewer Writing Style Profile");
    expect(prompt).toContain("Warm, concise, evidence-driven.");
    expect(prompt).toContain("Opens maker notes with 'Super clean'");
  });
});
