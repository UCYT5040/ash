import { randomUUID } from "node:crypto";
import os from "node:os";
import { fileURLToPath } from "node:url";
import {
  resolveRejectMessagesConfig,
  type AcpAvailableCommand,
  type AcpSession,
  type AnalyzeEditsRequest,
  type LearningTrainRequest,
  type TranscriptEntry,
} from "@ash/shared";
import {
  buildDeterministicRejection,
  getFailedBlockingChecks,
} from "../acp/deterministic";
import { runAcpChatTurn, runTriage } from "../acp/triage";
import { createSqliteAcpStore } from "../acp/store";
import { AriAdapter } from "../ari/adapter";
import { computeAuditFingerprint } from "../audit/fingerprint";
import { createSqliteAuditStore } from "../audit/sqlite-store";
import { selectChecks } from "../checks/registry";
import { ensureRepoCloned } from "../checks/repo";
import {
  buildAuditBundle,
  checksRequireDecisions,
  checksRequireRepo,
  DEFAULT_CHECK_TIMEOUT_MS,
  runChecks,
} from "../checks/runner";
import type { RepoHandle } from "../checks/types";
import {
  loadAriCookie,
  loadDecisionApiKey,
  loadHorizonsCookie,
  type CredentialOptions,
} from "../config/credentials";
import {
  readConfig,
  resolveAcpConfig,
  resolveBaseUrl,
  resolveDaemonConfig,
  resolveDecisionsConfig,
  resolveHorizonsBaseUrl,
  resolveRunnerConfig,
} from "../config/store";
import { LeaseConflictError } from "../coordinator/client";
import { createDecisionClient } from "../decisions/client";
import type { DecisionClient } from "../decisions/types";
import { HorizonsAdapter } from "../horizons/adapter";
import { analyzeReviewerEdits, analyzeReviewerStyle } from "../learning/analyzer";
import {
  sampleAriPastReviews,
  sampleHorizonsPastReviews,
  type SampledPastReview,
} from "../learning/sampler";
import { detectDemoRecipe } from "../runner/detect-recipe";
import { resolveBottlesRunner, resolveCommandRunner } from "../runner/resolve";
import type { CoordinatorBridge } from "./bridge";

export type DaemonJobKind = "check" | "triage" | "chat" | "learn";
export type DaemonJobSource = "manual" | "background";
export type DaemonJobStatus = "queued" | "running" | "completed" | "failed" | "skipped" | "cancelled";

export interface AcpStreamEvent {
  kind: "chunk" | "tool" | "status" | "commands" | "done" | "error";
  programSlug: string;
  projectId: string;
  sessionId?: string;
  text: string;
  commands?: AcpAvailableCommand[];
}

export interface DaemonJob {
  id: string;
  kind: DaemonJobKind;
  source: DaemonJobSource;
  programSlug: string;
  projectId: string;
  status: DaemonJobStatus;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  summary: string | null;
}

export interface DaemonJobManagerOptions {
  configPath: string;
  bridge: CoordinatorBridge;
  credentialOptions?: CredentialOptions;
  pollIntervalMs?: number;
  skipCooldownMs?: number;
  maxHistory?: number;
  onJobUpdate?: (job: DaemonJob) => void;
  onAcpStream?: (event: AcpStreamEvent) => void;
}

const DEFAULT_POLL_INTERVAL_MS = 30_000;
const DEFAULT_SKIP_COOLDOWN_MS = 5 * 60_000;
const DEFAULT_MAX_HISTORY = 100;

export class DaemonJobManager {
  private readonly configPath: string;
  private readonly bridge: CoordinatorBridge;
  private readonly credentialOptions?: CredentialOptions;
  private readonly pollIntervalMs: number;
  private readonly skipCooldownMs: number;
  private readonly maxHistory: number;
  private readonly onJobUpdate?: (job: DaemonJob) => void;
  private readonly onAcpStream?: (event: AcpStreamEvent) => void;

  private readonly jobs = new Map<string, DaemonJob>();
  private readonly inFlightKeys = new Map<string, string>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly skippedAt = new Map<string, number>();
  private readonly programNameCache = new Map<string, string>();

  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private polling = false;
  private backgroundEnabled = false;

  constructor(options: DaemonJobManagerOptions) {
    this.configPath = options.configPath;
    this.bridge = options.bridge;
    this.credentialOptions = options.credentialOptions;
    this.pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.skipCooldownMs = options.skipCooldownMs ?? DEFAULT_SKIP_COOLDOWN_MS;
    this.maxHistory = options.maxHistory ?? DEFAULT_MAX_HISTORY;
    this.onJobUpdate = options.onJobUpdate;
    this.onAcpStream = options.onAcpStream;
  }

  private async resolveProgramName(
    adapter: AriAdapter,
    programSlug: string,
  ): Promise<string | undefined> {
    const cached = this.programNameCache.get(programSlug);
    if (cached) return cached;
    try {
      const programs = await adapter.listPrograms();
      for (const p of programs) {
        if (p.id && p.name) this.programNameCache.set(p.id, p.name);
      }
      return this.programNameCache.get(programSlug);
    } catch {
      return undefined;
    }
  }

  private jobKey(programSlug: string, projectId: string): string {
    return `${programSlug}\0${projectId}`;
  }

  listJobs(): DaemonJob[] {
    return [...this.jobs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  }

  getJob(id: string): DaemonJob | null {
    const job = this.jobs.get(id);
    return job ? { ...job } : null;
  }

  getActiveCount(source?: DaemonJobSource): number {
    let count = 0;
    for (const job of this.jobs.values()) {
      if (job.status !== "queued" && job.status !== "running") continue;
      if (source && job.source !== source) continue;
      count += 1;
    }
    return count;
  }

  cancelJob(
    jobId: string,
  ):
    | { ok: true; job: DaemonJob }
    | { ok: false; reason: "not_found" | "not_active"; job?: DaemonJob } {
    const existing = this.jobs.get(jobId);
    if (!existing) {
      return { ok: false, reason: "not_found" };
    }
    if (existing.status !== "queued" && existing.status !== "running") {
      return { ok: false, reason: "not_active", job: { ...existing } };
    }

    const key = this.jobKey(existing.programSlug, existing.projectId);
    if (this.inFlightKeys.get(key) === jobId) {
      this.inFlightKeys.delete(key);
    }

    const updated = this.updateJob(jobId, {
      status: "cancelled",
      finishedAt: new Date().toISOString(),
      summary: "Cancelled by reviewer.",
      error: null,
    })!;

    const controller = this.controllers.get(jobId);
    if (controller && !controller.signal.aborted) {
      controller.abort(new Error("Cancelled by reviewer."));
    }

    this.onAcpStream?.({
      kind: "error",
      programSlug: existing.programSlug,
      projectId: existing.projectId,
      text: "Cancelled by reviewer.",
    });

    return { ok: true, job: updated };
  }

  private recordJob(job: DaemonJob): DaemonJob {
    this.jobs.set(job.id, job);
    this.onJobUpdate?.({ ...job });
    if (this.jobs.size > this.maxHistory) {
      const oldestFinished = [...this.jobs.values()]
        .filter((j) => j.status !== "queued" && j.status !== "running")
        .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      while (this.jobs.size > this.maxHistory && oldestFinished.length > 0) {
        const drop = oldestFinished.shift()!;
        this.jobs.delete(drop.id);
      }
    }
    return { ...job };
  }

  private updateJob(id: string, patch: Partial<DaemonJob>): DaemonJob | null {
    const existing = this.jobs.get(id);
    if (!existing) return null;
    const next = { ...existing, ...patch };
    return this.recordJob(next);
  }

  startBackgroundLoop(): void {
    this.backgroundEnabled = true;
    if (this.pollTimer) return;
    this.pollTimer = setInterval(() => {
      void this.pollBackground();
    }, this.pollIntervalMs);
    void this.pollBackground();
  }

  stopBackgroundLoop(): void {
    this.backgroundEnabled = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  notifyConfigChanged(): void {
    if (this.backgroundEnabled) {
      void this.pollBackground();
    }
  }

  private async getAriAdapter(config: Awaited<ReturnType<typeof readConfig>>): Promise<AriAdapter> {
    const cred = await loadAriCookie(this.credentialOptions);
    if (!cred) {
      throw new Error("Ari session cookie is not configured.");
    }
    return new AriAdapter({
      baseUrl: resolveBaseUrl(config),
      cookie: cred.value,
    });
  }

  private async getDecisionClient(
    config: Awaited<ReturnType<typeof readConfig>>,
  ): Promise<{
    client: DecisionClient | null;
    reason?: string;
    identity: { provider: "jev" | "gemini"; model: string } | null;
  }> {
    const resolved = resolveDecisionsConfig(config);
    if (!resolved) return { client: null, identity: null };
    const key = await loadDecisionApiKey(resolved.provider, this.credentialOptions);
    if (!key) {
      return {
        client: null,
        reason: `No API key configured for decisions provider "${resolved.provider}".`,
        identity: null,
      };
    }
    return {
      client: createDecisionClient({
        provider: resolved.provider,
        endpoint: resolved.endpoint,
        model: resolved.model,
        apiKey: key.value,
      }),
      identity: { provider: resolved.provider, model: resolved.model },
    };
  }

  startCheckJob(opts: {
    programSlug: string;
    projectId: string;
    noCache?: boolean;
    source?: DaemonJobSource;
  }): DaemonJob {
    const key = this.jobKey(opts.programSlug, opts.projectId);
    const activeId = this.inFlightKeys.get(key);
    if (activeId) {
      const active = this.jobs.get(activeId);
      if (active) return { ...active };
    }

    const job = this.recordJob({
      id: randomUUID(),
      kind: "check",
      source: opts.source ?? "manual",
      programSlug: opts.programSlug,
      projectId: opts.projectId,
      status: "running",
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      summary: null,
    });
    this.inFlightKeys.set(key, job.id);
    const controller = new AbortController();
    this.controllers.set(job.id, controller);

    void this.runCheckJobInternal(job.id, opts, controller.signal).finally(() => {
      this.controllers.delete(job.id);
      if (this.inFlightKeys.get(key) === job.id) {
        this.inFlightKeys.delete(key);
      }
    });

    return job;
  }

  private async runCheckJobInternal(
    jobId: string,
    opts: { programSlug: string; projectId: string; noCache?: boolean },
    signal: AbortSignal,
  ): Promise<void> {
    const auditStore = createSqliteAuditStore();
    try {
      const config = await readConfig(this.configPath);
      const adapter = await this.getAriAdapter(config);
      const [project, currentUser] = await Promise.all([
        adapter.getProject(opts.programSlug, opts.projectId),
        adapter.getCurrentUser().catch(() => null),
      ]);

      const selected = selectChecks({ tier: "static" });
      let repo: RepoHandle | null = null;
      let repoError: string | undefined;
      if (checksRequireRepo(selected)) {
        try {
          repo = await ensureRepoCloned(project.ship.repoUrl, { fetch: true, signal });
        } catch (err) {
          if (signal.aborted) return;
          repoError = err instanceof Error ? err.message : String(err);
        }
      }

      const decisionsRes = checksRequireDecisions(selected)
        ? await this.getDecisionClient(config)
        : { client: null, reason: undefined, identity: null };

      const commitSha = repo?.commitSha || project.evidence.commits[0]?.hash || "unknown";
      const fingerprint = computeAuditFingerprint({
        programSlug: opts.programSlug,
        project,
        commitSha,
        checkIds: selected.map((c) => c.id),
        decisions: decisionsRes.identity,
      });

      let bundle = !opts.noCache
        ? auditStore.getByFingerprint(fingerprint)?.bundle ?? null
        : null;

      let cached = Boolean(bundle);
      if (!bundle) {
        const results = await runChecks({
          checks: selected,
          project,
          program: opts.programSlug,
          repo,
          repoError,
          decisions: decisionsRes.client,
          decisionsReason: decisionsRes.reason,
          timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
          signal,
        });
        const demoRecipe = await detectDemoRecipe({ project, repo }).catch(() => null);
        const auditedBy = currentUser?.email || currentUser?.name || currentUser?.id || "ash-daemon";
        bundle = buildAuditBundle({
          project,
          program: opts.programSlug,
          commitSha,
          auditedBy,
          sandboxMode: config.runner?.backend === "host" ? "host" : "container",
          checks: results,
          demoRecipe,
        });
        if (!results.some((r) => r.status === "error")) {
          auditStore.save({
            fingerprint,
            programSlug: opts.programSlug,
            projectId: project.ship.id,
            commitSha,
            shipVersion: project.ship.version,
            ingestVersion: project.ship.ingestVersion,
            snapshotVersion: project.snapshot.version,
            auditedAt: bundle.auditedAt,
            auditedBy: bundle.auditedBy,
            isPartial: false,
            bundle,
            syncedAt: null,
          });
        }
      }

      const coord = this.bridge.getClient();
      if (coord) {
        try {
          await coord.client.uploadAudit({ fingerprint, isPartial: false, bundle });
          auditStore.markSynced(fingerprint);
        } catch {
          // Best-effort sync; local audit remains saved.
        }
      }

      const pass = bundle.checks.filter((c) => c.status === "pass").length;
      const warn = bundle.checks.filter((c) => c.status === "warn").length;
      const fail = bundle.checks.filter((c) => c.status === "fail").length;
      if (signal.aborted) return;
      this.updateJob(jobId, {
        status: "completed",
        finishedAt: new Date().toISOString(),
        summary: `${cached ? "Cached: " : ""}${pass} pass, ${warn} warn, ${fail} fail`,
      });
    } catch (err) {
      if (signal.aborted) return;
      this.updateJob(jobId, {
        status: "failed",
        finishedAt: new Date().toISOString(),
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      auditStore.close();
    }
  }

  startTriageJob(opts: {
    programSlug: string;
    projectId: string;
    source?: DaemonJobSource;
    takeover?: boolean;
    fresh?: boolean;
    noCache?: boolean;
    forceAcp?: boolean;
    feedbackPrompt?: string;
  }): DaemonJob {
    const key = this.jobKey(opts.programSlug, opts.projectId);
    const activeId = this.inFlightKeys.get(key);
    if (activeId) {
      const active = this.jobs.get(activeId);
      if (active) return { ...active };
    }

    const job = this.recordJob({
      id: randomUUID(),
      kind: "triage",
      source: opts.source ?? "manual",
      programSlug: opts.programSlug,
      projectId: opts.projectId,
      status: "running",
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      summary: null,
    });
    this.inFlightKeys.set(key, job.id);
    const controller = new AbortController();
    this.controllers.set(job.id, controller);

    void this.runTriageJobInternal(job.id, opts, controller.signal).finally(() => {
      this.controllers.delete(job.id);
      if (this.inFlightKeys.get(key) === job.id) {
        this.inFlightKeys.delete(key);
      }
    });

    return job;
  }

  private async runTriageJobInternal(
    jobId: string,
    opts: {
      programSlug: string;
      projectId: string;
      source?: DaemonJobSource;
      takeover?: boolean;
      fresh?: boolean;
      noCache?: boolean;
      forceAcp?: boolean;
      feedbackPrompt?: string;
    },
    signal: AbortSignal,
  ): Promise<void> {
    const key = this.jobKey(opts.programSlug, opts.projectId);
    const auditStore = createSqliteAuditStore();
    const acpStore = createSqliteAcpStore();
    const coord = this.bridge.getClient();
    let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    let leaseActive = false;
    let releaseStatus: "completed" | "released" = "released";
    let remoteHandoffTranscript: TranscriptEntry[] | undefined;

    try {
      const config = await readConfig(this.configPath);

      if (coord) {
        try {
          await coord.client.acquireLease({
            daemonId: coord.daemonId,
            reviewerId: coord.reviewerId,
            programSlug: opts.programSlug,
            projectId: opts.projectId,
            ttlMs: coord.leaseTtlMs,
          });
          leaseActive = true;
        } catch (err) {
          if (err instanceof LeaseConflictError) {
            if (opts.takeover) {
              await coord.client.transferLease(opts.programSlug, opts.projectId, {
                targetDaemonId: coord.daemonId,
                targetReviewerId: coord.reviewerId,
                force: true,
                reason: "Daemon takeover",
              });
              leaseActive = true;
              try {
                const snap = (await coord.client.getProjectSnapshot(
                  opts.programSlug,
                  opts.projectId,
                )) as { latestSession?: AcpSession | null };
                if (snap.latestSession?.sessionId) {
                  remoteHandoffTranscript = await coord.client.getTranscript(
                    snap.latestSession.sessionId,
                  );
                }
              } catch {
                // continue without prior transcript
              }
            } else if (opts.source === "background") {
              this.skippedAt.set(key, Date.now());
              this.updateJob(jobId, {
                status: "skipped",
                finishedAt: new Date().toISOString(),
                summary: err.reason,
              });
              return;
            } else {
              throw err;
            }
          } else {
            throw err;
          }
        }

        heartbeatTimer = setInterval(() => {
          void coord.client
            .heartbeatLease(
              opts.programSlug,
              opts.projectId,
              coord.daemonId,
              "running",
              coord.leaseTtlMs,
            )
            .catch(() => {});
        }, coord.heartbeatIntervalMs);
      }

      const adapter = await this.getAriAdapter(config);
      const [project, currentUser, programName] = await Promise.all([
        adapter.getProject(opts.programSlug, opts.projectId),
        adapter.getCurrentUser().catch(() => null),
        this.resolveProgramName(adapter, opts.programSlug),
      ]);

      const runnerConfig = resolveRunnerConfig(config);
      let sandboxBackend: string | null = null;
      let effectiveBottle: string | undefined;
      try {
        const resolvedRunner =
          runnerConfig.backend === "bottles"
            ? await resolveBottlesRunner({ runnerConfig })
            : resolveCommandRunner({ runnerConfig });
        sandboxBackend = resolvedRunner.backend;
        if (resolvedRunner.backend === "bottles") {
          effectiveBottle = runnerConfig.bottleName;
        }
      } catch {
        sandboxBackend = null;
      }

      const selected = selectChecks({ tier: "static" });
      let repo: RepoHandle | null = null;
      let repoError: string | undefined;
      if (checksRequireRepo(selected)) {
        try {
          repo = await ensureRepoCloned(project.ship.repoUrl, { fetch: true, signal });
        } catch (err) {
          if (signal.aborted) return;
          repoError = err instanceof Error ? err.message : String(err);
        }
      }

      const decisionsRes = checksRequireDecisions(selected)
        ? await this.getDecisionClient(config)
        : { client: null, reason: undefined, identity: null };

      const commitSha = repo?.commitSha || project.evidence.commits[0]?.hash || "unknown";
      const fingerprint = computeAuditFingerprint({
        programSlug: opts.programSlug,
        project,
        commitSha,
        checkIds: selected.map((c) => c.id),
        decisions: decisionsRes.identity,
      });

      let bundle = !opts.noCache
        ? auditStore.getByFingerprint(fingerprint)?.bundle ?? null
        : null;
      if (!bundle) {
        const results = await runChecks({
          checks: selected,
          project,
          program: opts.programSlug,
          repo,
          repoError,
          decisions: decisionsRes.client,
          decisionsReason: decisionsRes.reason,
          timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
          signal,
        });
        const demoRecipe = await detectDemoRecipe({ project, repo }).catch(() => null);
        const auditedBy = currentUser?.email || currentUser?.name || currentUser?.id || "ash-daemon";
        bundle = buildAuditBundle({
          project,
          program: opts.programSlug,
          commitSha,
          auditedBy,
          sandboxMode: sandboxBackend && sandboxBackend !== "host" ? "container" : "host",
          checks: results,
          demoRecipe,
        });
        if (!results.some((r) => r.status === "error")) {
          auditStore.save({
            fingerprint,
            programSlug: opts.programSlug,
            projectId: project.ship.id,
            commitSha,
            shipVersion: project.ship.version,
            ingestVersion: project.ship.ingestVersion,
            snapshotVersion: project.snapshot.version,
            auditedAt: bundle.auditedAt,
            auditedBy: bundle.auditedBy,
            isPartial: false,
            bundle,
            syncedAt: null,
          });
        }
      }

      if (coord) {
        try {
          await coord.client.uploadAudit({ fingerprint, isPartial: false, bundle });
          auditStore.markSynced(fingerprint);
        } catch {
          // Best-effort sync
        }
      }

      const failedBlocking = getFailedBlockingChecks(bundle);
      const acpConfig = resolveAcpConfig(config);

      if (failedBlocking.length > 0 && !opts.feedbackPrompt && !opts.forceAcp) {
        const remotePrefs = coord
          ? await coord.client.getPreferences().catch(() => null)
          : null;
        const rejectMessages =
          remotePrefs?.rejectMessages ?? resolveRejectMessagesConfig(config.rejectMessages);
        const rec = buildDeterministicRejection({
          programSlug: opts.programSlug,
          projectId: project.ship.id,
          commitSha,
          failedBlockingChecks: failedBlocking,
          rejectMessages,
        });

        acpStore.saveRecommendation(rec);
        if (coord) {
          try {
            await coord.client.uploadRecommendation({ recommendation: rec });
          } catch {
            // Best-effort sync
          }
        }

        this.onAcpStream?.({
          kind: "done",
          programSlug: opts.programSlug,
          projectId: opts.projectId,
          text: "Deterministic rejection generated from failed blocking static checks (ACP did not run).",
        });

        releaseStatus = "completed";
        this.updateJob(jobId, {
          status: "completed",
          finishedAt: new Date().toISOString(),
          summary: `Deterministic REJECTED (ACP skipped): ${rec.summary}`,
        });
        return;
      }

      if (!acpConfig) {
        throw new Error("ACP provider and model are not configured.");
      }

      const [learningContext, reviewerComments] = coord
        ? await Promise.all([
            coord.client.getLearningContext(opts.programSlug).catch(() => null),
            coord.client.listReviewerComments(opts.programSlug, opts.projectId).catch(() => []),
          ])
        : [null, []];

      const mcpScriptPath = fileURLToPath(new URL("../index.ts", import.meta.url));
      const ownerReviewerId =
        coord?.reviewerId ||
        currentUser?.email ||
        currentUser?.id ||
        os.userInfo().username ||
        "local-reviewer";
      const ownerDaemonId = coord?.daemonId || `daemon-${os.hostname()}`;

      const result = await runTriage({
        provider: acpConfig.provider,
        model: acpConfig.model,
        programSlug: opts.programSlug,
        programName,
        project,
        audit: bundle,
        commitSha,
        repoPath: repo?.path ?? null,
        ownerReviewerId,
        ownerDaemonId,
        sandboxBackend,
        bottleName: effectiveBottle,
        configPathOverride: this.configPath,
        forceFresh: Boolean(opts.fresh || opts.takeover),
        remoteHandoffTranscript,
        feedbackPrompt: opts.feedbackPrompt,
        reviewGuide: learningContext?.reviewGuide.content,
        styleProfile: learningContext?.styleProfile ?? null,
        reviewerComments,
        acpStore,
        mcpScriptPath,
        signal,
        onAssistantChunk: (text) => {
          this.onAcpStream?.({
            kind: "chunk",
            programSlug: opts.programSlug,
            projectId: opts.projectId,
            text,
          });
        },
        onToolUpdate: (text) => {
          this.onAcpStream?.({
            kind: "tool",
            programSlug: opts.programSlug,
            projectId: opts.projectId,
            text,
          });
        },
        onAvailableCommands: (commands) => {
          this.onAcpStream?.({
            kind: "commands",
            programSlug: opts.programSlug,
            projectId: opts.projectId,
            text: "",
            commands,
          });
        },
        onStatus: (text) => {
          this.onAcpStream?.({
            kind: "status",
            programSlug: opts.programSlug,
            projectId: opts.projectId,
            text,
          });
        },
        // Never block a daemon/background job waiting for stdin permission prompts.
        confirmUnsandboxed: async () => false,
      });

      this.onAcpStream?.({
        kind: "done",
        programSlug: opts.programSlug,
        projectId: opts.projectId,
        sessionId: result.session.sessionId,
        text: "Triage completed.",
      });

      if (coord) {
        try {
          const entries = acpStore.getTranscript(result.session.sessionId);
          if (entries.length > 0) {
            await coord.client.appendTranscript({
              sessionId: result.session.sessionId,
              entries,
            });
          }
          if (result.recommendation) {
            await coord.client.uploadRecommendation({
              recommendation: result.recommendation,
              session: result.session,
            });
          }
        } catch {
          // Best-effort sync
        }
      }

      releaseStatus = "completed";
      const jobSummary = !result.recommendation
        ? "Triage completed without recommendation."
        : result.deterministicKept
          ? `Deterministic REJECTED: ${result.recommendation.summary}`
          : `${result.recommendation.decision.toUpperCase()}: ${result.recommendation.summary}`;
      if (signal.aborted) return;
      this.updateJob(jobId, {
        status: "completed",
        finishedAt: new Date().toISOString(),
        summary: jobSummary,
      });
    } catch (err) {
      if (signal.aborted) return;
      const errorText = err instanceof Error ? err.message : String(err);
      this.onAcpStream?.({
        kind: "error",
        programSlug: opts.programSlug,
        projectId: opts.projectId,
        text: errorText,
      });
      this.updateJob(jobId, {
        status: "failed",
        finishedAt: new Date().toISOString(),
        error: errorText,
      });
    } finally {
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (coord && leaseActive) {
        await coord.client
          .releaseLease(opts.programSlug, opts.projectId, coord.daemonId, releaseStatus)
          .catch(() => {});
      }
      auditStore.close();
      acpStore.close();
    }
  }

  startChatJob(opts: {
    programSlug: string;
    projectId: string;
    message: string;
    fresh?: boolean;
    takeover?: boolean;
  }): DaemonJob {
    const key = this.jobKey(opts.programSlug, opts.projectId);
    const activeId = this.inFlightKeys.get(key);
    if (activeId) {
      const active = this.jobs.get(activeId);
      if (active) return { ...active };
    }

    const job = this.recordJob({
      id: randomUUID(),
      kind: "chat",
      source: "manual",
      programSlug: opts.programSlug,
      projectId: opts.projectId,
      status: "running",
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      summary: null,
    });
    this.inFlightKeys.set(key, job.id);
    const controller = new AbortController();
    this.controllers.set(job.id, controller);

    void this.runChatJobInternal(job.id, opts, controller.signal).finally(() => {
      this.controllers.delete(job.id);
      if (this.inFlightKeys.get(key) === job.id) {
        this.inFlightKeys.delete(key);
      }
    });

    return job;
  }

  private async runChatJobInternal(
    jobId: string,
    opts: {
      programSlug: string;
      projectId: string;
      message: string;
      fresh?: boolean;
      takeover?: boolean;
    },
    signal: AbortSignal,
  ): Promise<void> {
    const acpStore = createSqliteAcpStore();
    const coord = this.bridge.getClient();
    let remoteHandoffTranscript: TranscriptEntry[] | undefined;

    try {
      const config = await readConfig(this.configPath);
      const acpConfig = resolveAcpConfig(config);
      if (!acpConfig) {
        throw new Error("ACP provider and model are not configured.");
      }

      if (coord && opts.takeover) {
        try {
          const snap = (await coord.client.getProjectSnapshot(
            opts.programSlug,
            opts.projectId,
          )) as { latestSession?: AcpSession | null };
          if (snap.latestSession?.sessionId) {
            remoteHandoffTranscript = await coord.client.getTranscript(
              snap.latestSession.sessionId,
            );
          }
        } catch {
          // continue without prior remote transcript
        }
      }

      const adapter = await this.getAriAdapter(config);
      const [project, currentUser] = await Promise.all([
        adapter.getProject(opts.programSlug, opts.projectId),
        adapter.getCurrentUser().catch(() => null),
      ]);

      const runnerConfig = resolveRunnerConfig(config);
      let sandboxBackend: string | null = null;
      let effectiveBottle: string | undefined;
      try {
        const resolvedRunner =
          runnerConfig.backend === "bottles"
            ? await resolveBottlesRunner({ runnerConfig })
            : resolveCommandRunner({ runnerConfig });
        sandboxBackend = resolvedRunner.backend;
        if (resolvedRunner.backend === "bottles") {
          effectiveBottle = runnerConfig.bottleName;
        }
      } catch {
        sandboxBackend = null;
      }

      let repo: RepoHandle | null = null;
      try {
        repo = await ensureRepoCloned(project.ship.repoUrl, { fetch: false });
      } catch {
        repo = null;
      }

      const commitSha = repo?.commitSha || project.evidence.commits[0]?.hash || "unknown";
      const mcpScriptPath = fileURLToPath(new URL("../index.ts", import.meta.url));
      const ownerReviewerId =
        coord?.reviewerId ||
        currentUser?.email ||
        currentUser?.id ||
        os.userInfo().username ||
        "local-reviewer";
      const ownerDaemonId = coord?.daemonId || `daemon-${os.hostname()}`;

      const result = await runAcpChatTurn({
        provider: acpConfig.provider,
        model: acpConfig.model,
        programSlug: opts.programSlug,
        project,
        commitSha,
        repoPath: repo?.path ?? null,
        message: opts.message,
        ownerReviewerId,
        ownerDaemonId,
        sandboxBackend,
        bottleName: effectiveBottle,
        configPathOverride: this.configPath,
        forceFresh: Boolean(opts.fresh),
        remoteHandoffTranscript,
        acpStore,
        mcpScriptPath,
        signal,
        onAssistantChunk: (text) => {
          this.onAcpStream?.({
            kind: "chunk",
            programSlug: opts.programSlug,
            projectId: opts.projectId,
            text,
          });
        },
        onToolUpdate: (text) => {
          this.onAcpStream?.({
            kind: "tool",
            programSlug: opts.programSlug,
            projectId: opts.projectId,
            text,
          });
        },
        onAvailableCommands: (commands) => {
          this.onAcpStream?.({
            kind: "commands",
            programSlug: opts.programSlug,
            projectId: opts.projectId,
            text: "",
            commands,
          });
        },
        onStatus: (text) => {
          this.onAcpStream?.({
            kind: "status",
            programSlug: opts.programSlug,
            projectId: opts.projectId,
            text,
          });
        },
        confirmUnsandboxed: async () => false,
      });

      if (coord) {
        try {
          const entries = acpStore.getTranscript(result.session.sessionId);
          if (entries.length > 0) {
            await coord.client.appendTranscript({
              sessionId: result.session.sessionId,
              entries,
            });
          }
          if (result.recommendation) {
            await coord.client.uploadRecommendation({
              recommendation: result.recommendation,
              session: result.session,
            });
          }
        } catch {
          // Best-effort sync
        }
      }

      this.onAcpStream?.({
        kind: "done",
        programSlug: opts.programSlug,
        projectId: opts.projectId,
        sessionId: result.session.sessionId,
        text: "Chat turn completed.",
      });
      if (signal.aborted) return;
      this.updateJob(jobId, {
        status: "completed",
        finishedAt: new Date().toISOString(),
        summary: result.assistantText.slice(0, 140) || "Agent replied.",
      });
    } catch (err) {
      if (signal.aborted) return;
      const errorText = err instanceof Error ? err.message : String(err);
      this.onAcpStream?.({
        kind: "error",
        programSlug: opts.programSlug,
        projectId: opts.projectId,
        text: errorText,
      });
      this.updateJob(jobId, {
        status: "failed",
        finishedAt: new Date().toISOString(),
        error: errorText,
      });
    } finally {
      acpStore.close();
    }
  }

  async pollBackground(): Promise<void> {
    if (this.polling || !this.backgroundEnabled) return;
    this.polling = true;

    try {
      const config = await readConfig(this.configPath);
      const daemonCfg = resolveDaemonConfig(config);
      if (daemonCfg.backgroundTriageConcurrency <= 0 || daemonCfg.enrolledPrograms.length === 0) {
        return;
      }
      const mode = daemonCfg.backgroundMode;
      if (mode === "triage" && !resolveAcpConfig(config)) {
        return;
      }
      const ariCred = await loadAriCookie(this.credentialOptions);
      if (!ariCred) {
        return;
      }

      const availableSlots =
        daemonCfg.backgroundTriageConcurrency - this.getActiveCount("background");
      if (availableSlots <= 0) return;

      const adapter = new AriAdapter({
        baseUrl: resolveBaseUrl(config),
        cookie: ariCred.value,
      });

      const acpStore = mode === "triage" ? createSqliteAcpStore() : null;
      const auditStore = mode === "checks" ? createSqliteAuditStore() : null;
      let started = 0;
      try {
        for (const programSlug of daemonCfg.enrolledPrograms) {
          if (started >= availableSlots) break;
          const queue = await adapter.getQueue(programSlug, { page: 1, sort: "oldest" }).catch(() => null);
          if (!queue) continue;

          for (const row of queue.rows) {
            if (started >= availableSlots) break;
            const key = this.jobKey(programSlug, row.id);
            if (this.inFlightKeys.has(key)) continue;

            const lastSkip = this.skippedAt.get(key);
            if (lastSkip && Date.now() - lastSkip < this.skipCooldownMs) continue;

            if (mode === "checks") {
              if (auditStore?.getLatest(programSlug, row.id)) continue;
              this.startCheckJob({
                programSlug,
                projectId: row.id,
                source: "background",
              });
            } else {
              if (acpStore?.getLatestRecommendation(programSlug, row.id)) continue;
              this.startTriageJob({
                programSlug,
                projectId: row.id,
                source: "background",
              });
            }
            started += 1;
          }
        }
      } finally {
        acpStore?.close();
        auditStore?.close();
      }
    } finally {
      this.polling = false;
    }
  }

  startLearningJob(opts: LearningTrainRequest): DaemonJob {
    const key = this.jobKey("__learning__", "style-profile");
    const activeId = this.inFlightKeys.get(key);
    if (activeId) {
      const active = this.jobs.get(activeId);
      if (active) return { ...active };
    }

    const job = this.recordJob({
      id: randomUUID(),
      kind: "learn",
      source: "manual",
      programSlug: "__learning__",
      projectId: "style-profile",
      status: "running",
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      summary: "Starting review sampling…",
    });
    this.inFlightKeys.set(key, job.id);

    void this.runLearningJobInternal(job.id, opts).finally(() => {
      if (this.inFlightKeys.get(key) === job.id) {
        this.inFlightKeys.delete(key);
      }
    });

    return job;
  }

  private async runLearningJobInternal(
    jobId: string,
    opts: LearningTrainRequest,
  ): Promise<void> {
    const emitProgress = (msg: string) => {
      this.updateJob(jobId, { summary: msg });
      this.onAcpStream?.({
        kind: "status",
        programSlug: "__learning__",
        projectId: "style-profile",
        text: msg,
      });
    };

    try {
      const config = await readConfig(this.configPath);
      const acpConfig = resolveAcpConfig(config);
      if (!acpConfig) {
        throw new Error("ACP provider and model are not configured.");
      }

      const samples: SampledPastReview[] = [];
      let ariCount = 0;
      let horizonsCount = 0;

      if (opts.ari?.enabled) {
        const ariCred = await loadAriCookie(this.credentialOptions);
        if (!ariCred) {
          throw new Error("Ari session cookie is not configured.");
        }
        const programs =
          opts.ari.programs.length > 0
            ? opts.ari.programs
            : resolveDaemonConfig(config).enrolledPrograms;
        if (programs.length === 0) {
          throw new Error("Select at least one Ari program to sample.");
        }
        const adapter = new AriAdapter({
          baseUrl: resolveBaseUrl(config),
          cookie: ariCred.value,
        });
        const coord = this.bridge.getClient();
        const ariSamples = await sampleAriPastReviews(adapter, {
          programs,
          limit: opts.ari.limit,
          mineOnly: opts.ari.mineOnly,
          reviewerSlackId: coord?.reviewerId ?? null,
          onProgress: emitProgress,
        });
        ariCount = ariSamples.length;
        samples.push(...ariSamples);
      }

      if (opts.horizons?.enabled) {
        const horizonsCred = await loadHorizonsCookie(this.credentialOptions);
        if (!horizonsCred) {
          throw new Error("Horizons session cookie is not configured.");
        }
        const adapter = new HorizonsAdapter({
          baseUrl: opts.horizons.baseUrl ?? resolveHorizonsBaseUrl(config),
          cookie: horizonsCred.value,
        });
        const hSamples = await sampleHorizonsPastReviews(adapter, {
          limit: opts.horizons.limit,
          mineOnly: opts.horizons.mineOnly,
          onProgress: emitProgress,
        });
        horizonsCount = hSamples.length;
        samples.push(...hSamples);
      }

      if (samples.length === 0) {
        throw new Error("No past reviews with written notes were found for the selected sources.");
      }

      emitProgress(
        `Analyzing ${samples.length} review(s) (${ariCount} Ari, ${horizonsCount} Horizons)…`,
      );
      const profile = await analyzeReviewerStyle({
        provider: acpConfig.provider,
        model: acpConfig.model,
        samples,
        onStatus: emitProgress,
      });

      const coord = this.bridge.getClient();
      if (coord) {
        emitProgress("Saving style profile to coordinator…");
        await coord.client.saveStyleProfile(profile);
      }

      this.onAcpStream?.({
        kind: "done",
        programSlug: "__learning__",
        projectId: "style-profile",
        text: `Analyzed ${samples.length} reviews (${ariCount} Ari, ${horizonsCount} Horizons).`,
      });
      this.updateJob(jobId, {
        status: "completed",
        finishedAt: new Date().toISOString(),
        summary: `Analyzed ${samples.length} reviews (${ariCount} Ari, ${horizonsCount} Horizons)`,
      });
    } catch (err) {
      const errorText = err instanceof Error ? err.message : String(err);
      this.onAcpStream?.({
        kind: "error",
        programSlug: "__learning__",
        projectId: "style-profile",
        text: errorText,
      });
      this.updateJob(jobId, {
        status: "failed",
        finishedAt: new Date().toISOString(),
        error: errorText,
      });
    }
  }

  startAnalyzeEditsJob(opts: AnalyzeEditsRequest): DaemonJob {
    const key = this.jobKey("__learning__", "edit-analysis");
    const activeId = this.inFlightKeys.get(key);
    if (activeId) {
      const active = this.jobs.get(activeId);
      if (active) return { ...active };
    }

    const job = this.recordJob({
      id: randomUUID(),
      kind: "learn",
      source: "manual",
      programSlug: "__learning__",
      projectId: "edit-analysis",
      status: "running",
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      summary: "Loading recent edits…",
    });
    this.inFlightKeys.set(key, job.id);

    void this.runAnalyzeEditsJobInternal(job.id, opts).finally(() => {
      if (this.inFlightKeys.get(key) === job.id) {
        this.inFlightKeys.delete(key);
      }
    });

    return job;
  }

  private async runAnalyzeEditsJobInternal(
    jobId: string,
    opts: AnalyzeEditsRequest,
  ): Promise<void> {
    const emitProgress = (msg: string) => {
      this.updateJob(jobId, { summary: msg });
      this.onAcpStream?.({
        kind: "status",
        programSlug: "__learning__",
        projectId: "edit-analysis",
        text: msg,
      });
    };

    try {
      const config = await readConfig(this.configPath);
      const acpConfig = resolveAcpConfig(config);
      if (!acpConfig) {
        throw new Error("ACP provider and model are not configured.");
      }

      const coord = this.bridge.getClient();
      if (!coord) {
        throw new Error("Daemon must be connected to the coordinator to load recent edits.");
      }

      const [edits, currentProfile] = await Promise.all([
        coord.client.getRecentEdits({
          limit: opts.limit,
          onlyUnanalyzed: !opts.includeAnalyzed,
        }),
        coord.client.getStyleProfile(),
      ]);

      if (edits.length === 0) {
        throw new Error("No edits match the selected filter.");
      }

      const { profile, changeSummary } = await analyzeReviewerEdits({
        provider: acpConfig.provider,
        model: acpConfig.model,
        currentProfile,
        edits,
        onStatus: emitProgress,
      });

      emitProgress("Saving refined style profile…");
      await coord.client.saveStyleProfile(profile);
      await coord.client.markEditsAnalyzed(
        edits.map((e) => e.editId),
        changeSummary,
      );

      this.onAcpStream?.({
        kind: "done",
        programSlug: "__learning__",
        projectId: "edit-analysis",
        text: changeSummary,
      });
      this.updateJob(jobId, {
        status: "completed",
        finishedAt: new Date().toISOString(),
        summary: `Refined style from ${edits.length} edit(s): ${changeSummary}`,
      });
    } catch (err) {
      const errorText = err instanceof Error ? err.message : String(err);
      this.onAcpStream?.({
        kind: "error",
        programSlug: "__learning__",
        projectId: "edit-analysis",
        text: errorText,
      });
      this.updateJob(jobId, {
        status: "failed",
        finishedAt: new Date().toISOString(),
        error: errorText,
      });
    }
  }
}
