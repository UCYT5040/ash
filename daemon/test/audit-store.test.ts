import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AriProject, AuditBundle } from "@ash/shared";
import { computeAuditFingerprint } from "../src/audit/fingerprint";
import { createSqliteAuditStore } from "../src/audit/sqlite-store";
import type { AuditRecord } from "../src/audit/types";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ash-audit-"));
  tempDirs.push(dir);
  return dir;
}

function makeProject(overrides: Partial<AriProject> = {}): AriProject {
  return {
    ship: {
      id: "sub_1",
      projectId: "proj_1",
      title: "App",
      description: "Desc",
      author: "Ada",
      authorSlackId: null,
      status: "pending",
      ingestVersion: 1,
      version: 1,
      track: "software",
      repoUrl: "https://github.com/ada/app",
      extraRepoUrls: [],
      demoUrl: "https://app.example.com",
      thumbnailUrl: "https://cdn.example.com/thumb.png",
      meta: null,
      color: "#338eda",
      receivedAt: "2026-12-24T00:00:00.000Z",
      ago: "1h",
      priority: false,
    },
    collaborators: null,
    makers: [{ name: "Ada", email: "ada@example.com", slackId: null, hackatimeUserId: null }],
    authors: [{ name: "Ada", email: "ada@example.com" }],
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
    ...overrides,
  };
}

function makeRecord(overrides: Partial<AuditRecord> = {}): AuditRecord {
  const bundle: AuditBundle = {
    projectId: "sub_1",
    programSlug: "prog_1",
    commitSha: "abc1234",
    auditedAt: "2026-12-24T12:00:00.000Z",
    auditedBy: "tester@example.com",
    sandboxMode: "host",
    checks: [
      {
        checkId: "repo-url",
        title: "Repository URL reachable",
        status: "pass",
        severity: "blocker",
        tier: "static",
        summary: "ok",
        durationMs: 5,
      },
    ],
    demoRecipe: null,
    artifacts: [],
  };

  return {
    fingerprint: "fp_1",
    programSlug: "prog_1",
    projectId: "sub_1",
    commitSha: "abc1234",
    shipVersion: 1,
    ingestVersion: 1,
    snapshotVersion: 1,
    auditedAt: bundle.auditedAt,
    auditedBy: bundle.auditedBy,
    isPartial: false,
    bundle,
    syncedAt: null,
    ...overrides,
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("audit/fingerprint", () => {
  test("is deterministic regardless of checkIds ordering and sensitive to commit/ship/meta/provider", () => {
    const project = makeProject();
    const base = computeAuditFingerprint({
      programSlug: "prog_1",
      project,
      commitSha: "abc1234",
      checkIds: ["b", "a"],
      decisions: { provider: "gemini", model: "gemini-decision-2" },
    });

    const reordered = computeAuditFingerprint({
      programSlug: "prog_1",
      project,
      commitSha: "abc1234",
      checkIds: ["a", "b", "a"],
      decisions: { provider: "gemini", model: "gemini-decision-2" },
    });
    expect(reordered).toBe(base);

    expect(
      computeAuditFingerprint({
        programSlug: "prog_1",
        project,
        commitSha: "def5678",
        checkIds: ["a", "b"],
        decisions: { provider: "gemini", model: "gemini-decision-2" },
      }),
    ).not.toBe(base);

    expect(
      computeAuditFingerprint({
        programSlug: "prog_1",
        project: makeProject({ ship: { ...project.ship, id: "sub_2" } }),
        commitSha: "abc1234",
        checkIds: ["a", "b"],
        decisions: { provider: "gemini", model: "gemini-decision-2" },
      }),
    ).not.toBe(base);

    expect(
      computeAuditFingerprint({
        programSlug: "prog_1",
        project: makeProject({ ship: { ...project.ship, version: 2 } }),
        commitSha: "abc1234",
        checkIds: ["a", "b"],
        decisions: { provider: "gemini", model: "gemini-decision-2" },
      }),
    ).not.toBe(base);

    expect(
      computeAuditFingerprint({
        programSlug: "prog_1",
        project: makeProject({ ship: { ...project.ship, thumbnailUrl: "https://cdn.example.com/new.png" } }),
        commitSha: "abc1234",
        checkIds: ["a", "b"],
        decisions: { provider: "gemini", model: "gemini-decision-2" },
      }),
    ).not.toBe(base);

    expect(
      computeAuditFingerprint({
        programSlug: "prog_1",
        project,
        commitSha: "abc1234",
        checkIds: ["a", "b"],
        decisions: { provider: "jev", model: "jev-latest" },
      }),
    ).not.toBe(base);
  });
});

describe("audit/sqlite-store", () => {
  test("saves, retrieves by fingerprint, respects partial flag on getLatest, and marks synced", () => {
    const store = createSqliteAuditStore(":memory:");
    try {
      const fullOlder = makeRecord({
        fingerprint: "fp_old",
        auditedAt: "2026-12-24T10:00:00.000Z",
        bundle: { ...makeRecord().bundle, auditedAt: "2026-12-24T10:00:00.000Z" },
      });
      const fullNewer = makeRecord({
        fingerprint: "fp_new",
        commitSha: "def5678",
        auditedAt: "2026-12-24T11:00:00.000Z",
        bundle: { ...makeRecord().bundle, commitSha: "def5678", auditedAt: "2026-12-24T11:00:00.000Z" },
      });
      const partialNewest = makeRecord({
        fingerprint: "fp_partial",
        isPartial: true,
        auditedAt: "2026-12-24T12:00:00.000Z",
        bundle: { ...makeRecord().bundle, auditedAt: "2026-12-24T12:00:00.000Z" },
      });

      store.save(fullOlder);
      store.save(fullNewer);
      store.save(partialNewest);

      expect(store.getByFingerprint("fp_new")?.commitSha).toBe("def5678");
      expect(store.getByFingerprint("missing")).toBeNull();

      expect(store.getLatest("prog_1", "sub_1")?.fingerprint).toBe("fp_new");
      expect(store.getLatest("prog_1", "sub_1", { includePartial: true })?.fingerprint).toBe(
        "fp_partial",
      );

      expect(store.list({ programSlug: "prog_1" }).map((r) => r.fingerprint)).toEqual([
        "fp_new",
        "fp_old",
      ]);
      expect(
        store.list({ programSlug: "prog_1", includePartial: true, limit: 2 }).map((r) => r.fingerprint),
      ).toEqual(["fp_partial", "fp_new"]);

      store.markSynced("fp_new", "2026-12-24T12:30:00.000Z");
      expect(store.getByFingerprint("fp_new")?.syncedAt).toBe("2026-12-24T12:30:00.000Z");
    } finally {
      store.close();
    }
  });

  test("persists records to disk across reopen and supports idempotent upsert", async () => {
    const dir = await makeTempDir();
    const dbPath = path.join(dir, "nested", "audits.db");

    const store1 = createSqliteAuditStore(dbPath);
    store1.save(makeRecord({ fingerprint: "fp_disk", auditedBy: "first@example.com" }));
    store1.save(makeRecord({ fingerprint: "fp_disk", auditedBy: "second@example.com" }));
    store1.close();

    const store2 = createSqliteAuditStore(dbPath);
    const loaded = store2.getByFingerprint("fp_disk");
    expect(loaded?.auditedBy).toBe("second@example.com");
    store2.close();
  });

  test("deleteForProject and clearAll remove scoped or all audit records", () => {
    const store = createSqliteAuditStore(":memory:");
    try {
      store.save(makeRecord({ fingerprint: "fp_1", projectId: "sub_1", bundle: { ...makeRecord().bundle, projectId: "sub_1" } }));
      store.save(makeRecord({ fingerprint: "fp_2", projectId: "sub_2", bundle: { ...makeRecord().bundle, projectId: "sub_2" } }));
      expect(store.deleteForProject("prog_1", "sub_1")).toBe(1);
      expect(store.getByFingerprint("fp_1")).toBeNull();
      expect(store.getByFingerprint("fp_2")).not.toBeNull();
      expect(store.clearAll()).toBe(1);
      expect(store.list({ includePartial: true })).toHaveLength(0);
    } finally {
      store.close();
    }
  });
});
