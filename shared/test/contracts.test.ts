import { describe, expect, test } from "bun:test";
import {
  AcpSessionSchema,
  AuditBundleSchema,
  DaemonLeaseSchema,
  DEFAULT_REVIEW_GUIDE_MARKDOWN,
  defaultRejectMessagesConfig,
  DemoRecipeSchema,
  DemoStateSchema,
  formatRejectionMessage,
  getAriPrefilledDeflationReason,
  hasAriAutomaticDeflation,
  HumanReviewSchema,
  LearningContextSchema,
  LeaseAcquireResponseSchema,
  ProgramReviewGuideSchema,
  ProjectAssignmentSchema,
  RecommendationSchema,
  resolveRejectMessagesConfig,
  ReviewerClaimSchema,
  ReviewerStyleProfileSchema,
  SseEventSchema,
  TranscriptEntrySchema,
} from "../src";

const NOW = "2026-12-24T20:00:00.000Z";
const LATER = "2026-12-24T20:10:00.000Z";

describe("@ash/shared contracts", () => {
  test("DemoRecipeSchema stays backwards-compatible and accepts new lifecycle fields", () => {
    const legacy = DemoRecipeSchema.parse({
      kind: "live-url",
      source: "deterministic",
      url: "https://example.com",
    });
    expect(legacy.url).toBe("https://example.com");

    const cli = DemoRecipeSchema.parse({
      kind: "local",
      source: "acp",
      launchMode: "terminal",
      cwd: "app",
      installCmd: "bun install",
      buildCmd: "bun run build",
      startCmd: "bun run start",
      stopCmd: "pkill -f app",
      port: 3000,
    });
    expect(cli.launchMode).toBe("terminal");

    const state = DemoStateSchema.parse({
      projectId: "sub_1",
      programSlug: "prog_1",
      status: "running",
      launchMode: "terminal",
      startedAt: NOW,
    });
    expect(state.status).toBe("running");
  });

  test("RecommendationSchema, HumanReviewSchema, AcpSessionSchema, and TranscriptEntrySchema validate cleanly", () => {
    const rec = RecommendationSchema.parse({
      recommendationId: "rec_1",
      projectId: "sub_1",
      programSlug: "prog_1",
      commitSha: "abc1234",
      sessionId: "sess_1",
      createdAt: NOW,
      decision: "approved",
      confidence: 0.91,
      summary: "Project builds and matches requirements.",
      draftNote: "Nice work!",
      internalNote: "Dismissed readme-length warning after checking inline docs.",
      technicalFeatures: "Custom parser and renderer.",
      deflateSeconds: 1200,
      deflationReason: "Removed setup time.",
      demoExpectation: "works",
      flagDispositions: [
        { checkId: "readme-length", action: "dismiss", reason: "Concise but complete docs." },
      ],
      customFields: { tested_on_linux: true, tags: ["cli", "ts"] },
      checks: [true, true, false],
    });
    expect(rec.decision).toBe("approved");
    expect(rec.demoExpectation).toBe("works");

    expect(
      RecommendationSchema.safeParse({ ...rec, confidence: 1.5 }).success,
    ).toBe(false);

    const review = HumanReviewSchema.parse({
      recommendationId: rec.recommendationId,
      projectId: rec.projectId,
      programSlug: rec.programSlug,
      reviewerId: "rev_1",
      status: "edited",
      updatedAt: LATER,
      finalDecision: "approved",
      editedDraft: { note: "Great job!" },
    });
    expect(review.status).toBe("edited");

    const session = AcpSessionSchema.parse({
      sessionId: "sess_2",
      acpSessionId: "acp_xyz",
      programSlug: "prog_1",
      projectId: "sub_1",
      ownerReviewerId: "rev_2",
      ownerDaemonId: "daemon_2",
      handedOffFromSessionId: "sess_1",
      status: "running",
      lastCommitSha: "abc1234",
      createdAt: NOW,
      updatedAt: LATER,
    });
    expect(session.handedOffFromSessionId).toBe("sess_1");

    const entry = TranscriptEntrySchema.parse({
      seq: 0,
      at: NOW,
      sessionId: session.sessionId,
      kind: "tool_call",
      content: "read_file README.md",
      metadata: { tool: "read_file" },
    });
    expect(entry.kind).toBe("tool_call");
  });

  test("DaemonLeaseSchema and ReviewerClaimSchema remain cleanly decoupled", () => {
    const lease = DaemonLeaseSchema.parse({
      programSlug: "prog_1",
      projectId: "sub_1",
      daemonId: "daemon_1",
      reviewerId: "rev_1",
      status: "running",
      acquiredAt: NOW,
      heartbeatAt: NOW,
      expiresAt: LATER,
    });

    const claim = ReviewerClaimSchema.parse({
      programSlug: "prog_1",
      projectId: "sub_1",
      reviewerId: "rev_2",
      claimedAt: NOW,
      ariSynced: true,
    });

    const assignment = ProjectAssignmentSchema.parse({
      programSlug: "prog_1",
      projectId: "sub_1",
      daemonLease: lease,
      reviewerClaim: claim,
    });
    expect(assignment.daemonLease?.reviewerId).toBe("rev_1");
    expect(assignment.reviewerClaim?.reviewerId).toBe("rev_2");

    const conflict = LeaseAcquireResponseSchema.parse({
      acquired: false,
      lease,
      reason: "Another daemon holds an active lease.",
    });
    expect(conflict.acquired).toBe(false);
  });

  test("SseEventSchema validates REST+SSE push events", () => {
    const bundle = AuditBundleSchema.parse({
      projectId: "sub_1",
      programSlug: "prog_1",
      commitSha: "abc1234",
      auditedAt: NOW,
      auditedBy: "rev_1",
      sandboxMode: "container",
      checks: [],
      demoRecipe: null,
      artifacts: [],
    });

    expect(
      SseEventSchema.parse({
        event: "audit.saved",
        data: { fingerprint: "fp_1", isPartial: false, bundle },
      }).event,
    ).toBe("audit.saved");

    expect(
      SseEventSchema.parse({
        event: "heartbeat",
        data: { serverTime: NOW },
      }).event,
    ).toBe("heartbeat");

    expect(SseEventSchema.safeParse({ event: "unknown", data: {} }).success).toBe(false);
  });

  test("formatRejectionMessage supports spaces, lines, and dash-bullets plus partial config merge", () => {
    const defaults = defaultRejectMessagesConfig();
    expect(
      formatRejectionMessage(
        { ...defaults, joinStyle: "spaces" },
        { decision: "rejected", failedChecks: [{ checkId: "readme-exists" }] },
      ),
    ).toBe("Hi, Please add a README! Fix and reship!");

    expect(
      formatRejectionMessage(
        { ...defaults, joinStyle: "bullets" },
        { decision: "rejected", failedChecks: [{ checkId: "readme-exists" }] },
      ),
    ).toBe("Hi,\n- Please add a README!\nFix and reship!");

    expect(
      formatRejectionMessage(
        { ...defaults, joinStyle: "lines" },
        { decision: "rejected", failedChecks: [{ checkId: "readme-exists" }] },
      ),
    ).toBe("Hi,\nPlease add a README!\nFix and reship!");

    const custom = resolveRejectMessagesConfig({
      changesLeadIn: "Hey there,",
      changesExit: "",
      joinStyle: "bullets",
      checkMessages: { "readme-exists": "Add a clear README." },
    });
    expect(custom.rejectionLeadIn).toBe("Hi,");
    expect(custom.checkMessages["source-code"]).toBe(defaults.checkMessages["source-code"]);
    expect(
      formatRejectionMessage(custom, {
        decision: "changes",
        failedChecks: [
          { checkId: "readme-exists" },
          { checkId: "custom-blocker", summary: "Custom blocker summary." },
        ],
      }),
    ).toBe("Hey there,\n- Add a clear README.\n- Custom blocker summary.");
  });

  test("learning schemas and DEFAULT_REVIEW_GUIDE_MARKDOWN cover required justification elements", () => {
    expect(DEFAULT_REVIEW_GUIDE_MARKDOWN).toContain("What is the project?");
    expect(DEFAULT_REVIEW_GUIDE_MARKDOWN).toContain("Does it work?");
    expect(DEFAULT_REVIEW_GUIDE_MARKDOWN).toContain("Commits & tracked time");
    expect(DEFAULT_REVIEW_GUIDE_MARKDOWN).toContain("AI usage");
    expect(DEFAULT_REVIEW_GUIDE_MARKDOWN).toContain("README");
    expect(DEFAULT_REVIEW_GUIDE_MARKDOWN).toContain("Prior projects");
    expect(DEFAULT_REVIEW_GUIDE_MARKDOWN).toContain("all hours were approved");
    expect(DEFAULT_REVIEW_GUIDE_MARKDOWN).toContain("Rejection & Changes Internal Notes");
    expect(DEFAULT_REVIEW_GUIDE_MARKDOWN).toContain("Leave `technicalFeatures` empty");
    expect(DEFAULT_REVIEW_GUIDE_MARKDOWN).toContain("Technical Features");
    expect(DEFAULT_REVIEW_GUIDE_MARKDOWN).toContain("Deflation Reasoning");
    expect(DEFAULT_REVIEW_GUIDE_MARKDOWN).toContain("preserve that prefilled text as the base");
    expect(DEFAULT_REVIEW_GUIDE_MARKDOWN).toContain("optional** (leave empty/omitted) when `0h` are deflated");

    const guide = ProgramReviewGuideSchema.parse({
      programSlug: "phantom",
      content: DEFAULT_REVIEW_GUIDE_MARKDOWN,
      updatedAt: NOW,
      updatedBy: "U_ME",
    });

    // Legacy profile without rejectionAuditStyle stays valid
    const legacyProfile = ReviewerStyleProfileSchema.parse({
      overallSummary: "Concise, warm, and direct.",
      mannerisms: ["Starts maker notes with 'Hey!'"],
      justificationStyle: "Bullet-free 3-5 sentences ending with approved hours.",
      technicalFeaturesStyle: "Short stack summary (Ari only).",
      makerNoteStyle: "Encouraging and casual.",
      rejectMessageStyle: "Clear bulleted fixes with a kind closing.",
      examples: [
        {
          id: "ex_1",
          kind: "makerNote",
          source: "horizons",
          decision: "approved",
          projectTitle: "Sample",
          text: "Hey! Great project, works smoothly.",
        },
      ],
      stats: {
        ariCount: 0,
        horizonsCount: 1,
        totalCount: 1,
        approvedCount: 1,
        changesCount: 0,
        rejectedCount: 0,
      },
      sourcesUsed: ["horizons"],
      sampledAt: NOW,
      updatedAt: NOW,
    });
    expect(legacyProfile.rejectionAuditStyle).toBeUndefined();

    const profile = ReviewerStyleProfileSchema.parse({
      ...legacyProfile,
      rejectionAuditStyle: "Ultra-brief shorthand like 'bad screenshot' or 'slop :/'.",
      examples: [
        ...legacyProfile.examples,
        {
          id: "ex_2",
          kind: "rejectionAudit",
          source: "ari",
          decision: "changes",
          projectTitle: "Sample 2",
          text: "bad screenshot",
        },
      ],
      stats: {
        ariCount: 1,
        horizonsCount: 1,
        totalCount: 2,
        approvedCount: 1,
        changesCount: 1,
        rejectedCount: 0,
        avgRejectionAuditWords: 2,
      },
    });

    const ctx = LearningContextSchema.parse({
      programSlug: "phantom",
      reviewGuide: guide,
      styleProfile: profile,
    });
    expect(ctx.styleProfile?.examples).toHaveLength(2);
  });

  test("getAriPrefilledDeflationReason and hasAriAutomaticDeflation reflect Ari drafts and automatic cuts", () => {
    const emptyProj = {
      draft: null,
      automaticCutNotes: [] as string[],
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
        deductionsSeconds: null,
      },
    };
    expect(getAriPrefilledDeflationReason(emptyProj)).toBe("");
    expect(hasAriAutomaticDeflation(emptyProj)).toBe(false);

    const autoCutProj = {
      ...emptyProj,
      automaticCutNotes: [
        "30m was deflated by Fraud Squad after inspecting the fraud details. Their reason: ai typing",
      ],
      settlementEvidence: {
        ...emptyProj.settlementEvidence,
        deductionsSeconds: { cut_1: 1800 },
      },
    };
    expect(getAriPrefilledDeflationReason(autoCutProj)).toBe(
      "30m was deflated by Fraud Squad after inspecting the fraud details. Their reason: ai typing",
    );
    expect(hasAriAutomaticDeflation(autoCutProj)).toBe(true);

    const draftOverrideProj = {
      ...autoCutProj,
      draft: {
        note: "",
        audit: "",
        technicalFeatures: "",
        deflationReason: '1h deflated by FS: "a bit off"',
        adjustments: {},
        deflateSeconds: 3600,
        collaboratorDeflates: {},
        collaboratorNotes: {},
        fieldValues: {},
        checks: [],
        fixChecks: [],
      },
    };
    expect(getAriPrefilledDeflationReason(draftOverrideProj)).toBe('1h deflated by FS: "a bit off"');
  });
});
