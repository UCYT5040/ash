import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSqliteAcpStore } from "../src/acp/store";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ash-acp-store-"));
  tempDirs.push(dir);
  return dir;
}

const NOW = "2026-12-24T21:00:00.000Z";
const LATER = "2026-12-24T21:05:00.000Z";

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("acp/store", () => {
  test("persists sessions, sequential transcripts, immutable recommendations, human reviews, and demo recipes", async () => {
    const dir = await makeTempDir();
    const dbPath = path.join(dir, "audits.db");
    const store1 = createSqliteAcpStore(dbPath);

    store1.upsertSession({
      sessionId: "sess_1",
      acpSessionId: "acp_123",
      programSlug: "prog_1",
      projectId: "sub_1",
      ownerReviewerId: "rev_1",
      ownerDaemonId: "daemon_1",
      status: "running",
      lastCommitSha: "abc1234",
      createdAt: NOW,
      updatedAt: NOW,
    });
    store1.updateSessionStatus("sess_1", "completed", { acpSessionId: "acp_456" });

    store1.appendTranscript("sess_1", "user", "Review this project");
    store1.appendTranscript("sess_1", "assistant", "Checking repo...", { step: 1 });

    store1.saveRecommendation({
      recommendationId: "rec_1",
      projectId: "sub_1",
      programSlug: "prog_1",
      commitSha: "abc1234",
      sessionId: "sess_1",
      createdAt: NOW,
      decision: "approved",
      summary: "Looks great",
      draftNote: "Nice work!",
      demoExpectation: "works",
      flagDispositions: [],
    });

    // Immutability check: duplicate recommendationId must fail.
    expect(() =>
      store1.saveRecommendation({
        recommendationId: "rec_1",
        projectId: "sub_1",
        programSlug: "prog_1",
        commitSha: "abc1234",
        sessionId: "sess_1",
        createdAt: LATER,
        decision: "rejected",
        summary: "Overwrite attempt",
        draftNote: "No",
        demoExpectation: "broken",
        flagDispositions: [],
      }),
    ).toThrow();

    store1.saveHumanReview({
      recommendationId: "rec_1",
      projectId: "sub_1",
      programSlug: "prog_1",
      reviewerId: "rev_1",
      status: "accepted",
      updatedAt: LATER,
      finalDecision: "approved",
    });

    store1.saveDemoRecipe("prog_1", "sub_1", {
      kind: "local",
      source: "acp",
      confidence: "high",
      launchMode: "terminal",
      startCmd: "./my-app --help",
    });

    store1.saveAcpCheckResult({
      sessionId: "sess_1",
      checkId: "paid-work",
      status: "pass",
      severity: "blocker",
      summary: "No commercial or client indicators found.",
      updatedAt: LATER,
    });
    store1.saveProviderCommands("opencode", [
      { name: "compact", description: "Compact context" },
    ]);
    store1.close();

    // Reopen from disk to verify persistence.
    const store2 = createSqliteAcpStore(dbPath);
    const session = store2.getLatestSession("prog_1", "sub_1");
    expect(session?.acpSessionId).toBe("acp_456");
    expect(session?.status).toBe("completed");

    const transcript = store2.getTranscript("sess_1");
    expect(transcript.map((e) => [e.seq, e.kind])).toEqual([
      [0, "user"],
      [1, "assistant"],
    ]);
    expect(transcript[1]?.metadata).toEqual({ step: 1 });

    expect(store2.getLatestRecommendation("prog_1", "sub_1")?.decision).toBe("approved");
    expect(store2.getHumanReview("rec_1")?.status).toBe("accepted");
    expect(store2.getDemoRecipe("prog_1", "sub_1")?.startCmd).toBe("./my-app --help");
    expect(store2.getAcpCheckResults("sess_1")).toEqual([
      {
        sessionId: "sess_1",
        checkId: "paid-work",
        status: "pass",
        severity: "blocker",
        summary: "No commercial or client indicators found.",
        updatedAt: LATER,
      },
    ]);
    expect(store2.getProviderCommands("opencode")).toEqual([
      { name: "compact", description: "Compact context" },
    ]);

    // Clearing project cache removes sessions/transcripts/checks/recs/recipes but keeps humanReviews & provider commands.
    const cleared = store2.clearProject("prog_1", "sub_1");
    expect(cleared.sessions).toBe(1);
    expect(cleared.recommendations).toBe(1);
    expect(cleared.checks).toBe(1);
    expect(cleared.recipes).toBe(1);
    expect(store2.getLatestSession("prog_1", "sub_1")).toBeNull();
    expect(store2.getLatestRecommendation("prog_1", "sub_1")).toBeNull();
    expect(store2.getHumanReview("rec_1")?.status).toBe("accepted");
    expect(store2.getProviderCommands("opencode")).toHaveLength(1);
    store2.close();
  });
});
