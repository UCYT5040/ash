import os from "node:os";
import readline from "node:readline/promises";
import { fileURLToPath } from "node:url";
import type { Command } from "commander";
import {
  resolveRejectMessagesConfig,
  type AcpSession,
  type TranscriptEntry,
} from "@ash/shared";
import {
  buildDeterministicRejection,
  getFailedBlockingChecks,
} from "../../acp/deterministic";
import { runTriage, type TriageResult } from "../../acp/triage";
import { parseProjectTarget } from "../../ari/adapter";
import { computeAuditFingerprint } from "../../audit/fingerprint";
import type { AuditStore } from "../../audit/types";
import { selectChecks } from "../../checks/registry";
import { ensureRepoCloned, openLocalRepo } from "../../checks/repo";
import {
  buildAuditBundle,
  checksRequireDecisions,
  checksRequireRepo,
  DEFAULT_CHECK_TIMEOUT_MS,
  runChecks,
} from "../../checks/runner";
import type { CheckSubresources, RepoHandle } from "../../checks/types";
import {
  acpProviderSchema,
  resolveAcpConfig,
  resolveRunnerConfig,
  runnerBackendSchema,
  type AcpProvider,
  type RunnerBackendOption,
} from "../../config/store";
import type { DecisionClient } from "../../decisions/types";
import { detectDemoRecipe } from "../../runner/detect-recipe";
import { resolveBottlesRunner, resolveCommandRunner } from "../../runner/resolve";
import { LeaseConflictError, type CoordinatorClient } from "../../coordinator/client";
import { UsageError, type CliContext } from "../context";
import { formatTable, truncate } from "../output";

interface TriageCommandOptions {
  program?: string;
  provider?: string;
  model?: string;
  sandbox?: string;
  bottle?: string;
  repo?: string;
  fetch?: boolean;
  cache?: boolean;
  fresh?: boolean;
  timeout?: string;
  withSubresources?: boolean;
  takeover?: boolean;
  offline?: boolean;
  forceAcp?: boolean;
}

function parseProvider(raw: string | undefined): AcpProvider | undefined {
  if (raw === undefined) return undefined;
  const parsed = acpProviderSchema.safeParse(raw);
  if (!parsed.success) {
    throw new UsageError(
      `--provider must be "opencode", "antigravity", "claude", or "grok" (got "${raw}").`,
    );
  }
  return parsed.data;
}

function parseSandbox(raw: string | undefined): RunnerBackendOption | undefined {
  if (raw === undefined) return undefined;
  const parsed = runnerBackendSchema.safeParse(raw);
  if (!parsed.success) {
    throw new UsageError(
      `--sandbox must be "auto", "podman", "docker", "bottles", or "host" (got "${raw}").`,
    );
  }
  return parsed.data;
}

function parseTimeoutMs(raw: string | undefined): number {
  if (raw === undefined) return 300_000;
  if (!/^\d+$/.test(raw)) {
    throw new UsageError(`--timeout must be a positive integer in milliseconds (got "${raw}").`);
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new UsageError(`--timeout must be a positive integer in milliseconds (got "${raw}").`);
  }
  return value;
}

async function promptAllowUnsandboxed(reason: string, command?: string): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    return false;
  }
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stderr,
  });
  try {
    process.stderr.write(`\n[permission] ${reason}\n`);
    if (command) {
      process.stderr.write(`[permission] Command: ${command}\n`);
    }
    const answer = await rl.question("Allow once outside sandbox? [y/N] ");
    return /^y(?:es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

function formatTriageHuman(result: TriageResult): string {
  const lines: string[] = [
    `Triage: ${result.audit.projectId} (program: ${result.audit.programSlug})`,
    `Session: ${result.session.sessionId} (${result.resumed ? "resumed" : result.handedOff ? "handed off" : "new"}) | Commit: ${result.audit.commitSha.slice(0, 12)}`,
    "",
  ];

  if (result.acpChecks.length > 0) {
    lines.push("ACP checks:");
    lines.push(
      formatTable(
        ["STATUS", "SEVERITY", "CHECK", "SUMMARY"],
        result.acpChecks.map((c) => [
          c.status.toUpperCase(),
          c.severity,
          c.checkId,
          truncate(c.summary, 64),
        ]),
      ),
    );
    lines.push("");
  }

  if (result.missingAcpChecks.length > 0) {
    lines.push(`Missing ACP checks: ${result.missingAcpChecks.join(", ")}`);
    lines.push("");
  }

  if (result.recommendation) {
    const rec = result.recommendation;
    const prefix = result.deterministicKept
      ? "Deterministic rejection (confirmed by ACP)"
      : "Recommendation";
    lines.push(`${prefix}: ${rec.decision.toUpperCase()} (demo: ${rec.demoExpectation})`);
    lines.push(`Summary: ${rec.summary}`);
    if (rec.deflateSeconds && rec.deflateSeconds > 0) {
      lines.push(
        `Suggested deflation: ${Math.round(rec.deflateSeconds / 60)}m${rec.deflationReason ? ` (${rec.deflationReason})` : ""}`,
      );
    }
    if (rec.draftNote.trim()) {
      lines.push("");
      lines.push("Draft note to maker:");
      lines.push(rec.draftNote.trim());
    }
    if (rec.flagDispositions.length > 0) {
      lines.push("");
      lines.push("Flag dispositions:");
      for (const disp of rec.flagDispositions) {
        lines.push(`- ${disp.checkId}: ${disp.action.toUpperCase()} — ${disp.reason}`);
      }
    }
  } else {
    lines.push("Recommendation: (not submitted by ACP agent)");
  }

  return lines.join("\n");
}

export function registerTriageCommand(
  program: Command,
  getContext: () => CliContext,
): void {
  program
    .command("triage <id>")
    .description("Run static checks and an ACP triage session against an Ari submission")
    .option("-p, --program <slug>", "program slug (falls back to config.defaultProgram)")
    .option("--provider <id>", "override ACP provider (opencode, antigravity, claude, grok)")
    .option("--model <id>", "override ACP model ID")
    .option("--sandbox <backend>", "CommandRunner backend: auto, podman, docker, bottles, or host")
    .option("--bottle <name>", "Bottles bottle name (for --sandbox bottles)")
    .option("--repo <localPath>", "use an existing local git checkout instead of cloning")
    .option("--no-fetch", "reuse cached repository without running git fetch")
    .option("--no-cache", "ignore cached static audit results and re-run checks")
    .option("--fresh", "start a fresh ACP session instead of resuming prior session")
    .option("--timeout <ms>", "per-turn ACP prompt timeout in milliseconds (default: 300000)")
    .option("--with-subresources", "fetch timeline, makers, and README before running static checks")
    .option("--takeover", "force-transfer an active coordinator lease and pull prior transcript")
    .option("--offline", "skip coordinator lease acquisition and sync even if configured")
    .option("--force-acp", "run ACP triage even when blocking static checks fail")
    .action(async (targetInput: string, opts: TriageCommandOptions) => {
      const ctx = getContext();
      const [config, baseUrl, adapter] = await Promise.all([
        ctx.loadConfig(),
        ctx.getBaseUrl(),
        ctx.getAriAdapter(),
      ]);

      const configuredAcp = resolveAcpConfig(config);
      const provider = parseProvider(opts.provider) ?? configuredAcp?.provider;
      const model = opts.model?.trim() || configuredAcp?.model;
      if (opts.forceAcp && (!provider || !model)) {
        throw new UsageError(
          "ACP provider and model must be configured (`ash acp set`) or passed via --provider and --model.",
        );
      }

      const runnerConfig = resolveRunnerConfig(config);
      const sandboxOverride = parseSandbox(opts.sandbox);
      const requestedSandbox = sandboxOverride ?? runnerConfig.backend;
      let sandboxBackend: string | null = null;
      let effectiveBottle: string | undefined;
      try {
        const resolved =
          requestedSandbox === "bottles"
            ? await resolveBottlesRunner({
                backendOverride: sandboxOverride,
                bottleNameOverride: opts.bottle,
                runnerConfig,
              })
            : resolveCommandRunner({ backendOverride: sandboxOverride, runnerConfig });
        sandboxBackend = resolved.backend;
        if (resolved.backend === "bottles") {
          effectiveBottle = opts.bottle?.trim() || runnerConfig.bottleName;
        }
        if (resolved.backend === "host") {
          ctx.output.warn("CommandRunner is configured for unsandboxed host execution.");
        }
      } catch (err) {
        ctx.output.warn(
          `No CommandRunner backend available (${err instanceof Error ? err.message : String(err)}). MCP run_command will be unavailable.`,
        );
      }

      const defaultProgram = opts.program?.trim() || config.defaultProgram;
      const target = parseProjectTarget(targetInput, defaultProgram, baseUrl);
      const [project, currentUser] = await Promise.all([
        adapter.getProject(target.program, target.id),
        adapter.getCurrentUser().catch(() => null),
      ]);

      const selected = selectChecks({ tier: "static" });
      const subresources: CheckSubresources = {};
      if (opts.withSubresources) {
        const [timelineRes, makersRes, readmeRes] = await Promise.allSettled([
          adapter.getTimeline(target.program, target.id),
          adapter.getMakers(target.program, target.id),
          adapter.getReadme(target.program, target.id),
        ]);
        if (timelineRes.status === "fulfilled") subresources.timeline = timelineRes.value;
        if (makersRes.status === "fulfilled") subresources.makers = makersRes.value;
        if (readmeRes.status === "fulfilled") subresources.readme = readmeRes.value;
      }

      let repo: RepoHandle | null = null;
      let repoError: string | undefined;
      if (checksRequireRepo(selected)) {
        try {
          if (opts.repo) {
            ctx.output.info(`Using local repository at ${opts.repo}...`);
            repo = await openLocalRepo(opts.repo);
          } else {
            ctx.output.info(`Preparing repository ${project.ship.repoUrl}...`);
            repo = await ensureRepoCloned(project.ship.repoUrl, {
              fetch: opts.fetch !== false,
            });
          }
        } catch (err) {
          repoError = err instanceof Error ? err.message : String(err);
          ctx.output.warn(`Repository setup failed: ${repoError}`);
        }
      }

      let decisions: DecisionClient | null = null;
      let decisionsReason: string | undefined;
      let decisionsIdentity: { provider: "jev" | "gemini"; model: string } | null = null;
      if (checksRequireDecisions(selected)) {
        const resolution = await ctx.getDecisionClient();
        decisions = resolution.client;
        decisionsReason = resolution.reason;
        if (resolution.client) {
          decisionsIdentity = {
            provider: resolution.client.provider,
            model: resolution.client.model,
          };
        }
      }

      const commitSha = repo?.commitSha || project.evidence.commits[0]?.hash || "unknown";
      const canUseCache = !opts.repo;
      const shouldReadCache = canUseCache && opts.cache !== false;

      // Optional coordinator integration (skipped if unconfigured or --offline).
      let coordClient: CoordinatorClient | null = null;
      let coordDaemonId = `daemon-${os.hostname()}`;
      let coordReviewerId =
        currentUser?.email || currentUser?.id || os.userInfo().username || "local-reviewer";
      let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
      let leaseActive = false;
      let releaseStatus: "completed" | "released" = "released";
      let remoteHandoffTranscript: TranscriptEntry[] | undefined;

      if (!opts.offline) {
        const coordRes = await ctx.getCoordinatorClient();
        if (coordRes.client && coordRes.config) {
          coordClient = coordRes.client;
          coordDaemonId = coordRes.config.daemonId;
          coordReviewerId = coordRes.config.reviewerId;

          const reg = await coordClient.register({
            daemonId: coordDaemonId,
            reviewerId: coordReviewerId,
            version: "0.1.0",
            platform: process.platform,
            sandboxMode: sandboxBackend && sandboxBackend !== "host" ? "container" : "host",
            programs: [target.program],
          });

          try {
            const lease = await coordClient.acquireLease({
              daemonId: coordDaemonId,
              reviewerId: coordReviewerId,
              programSlug: target.program,
              projectId: project.ship.id,
              ttlMs: reg.leaseTtlMs,
            });
            leaseActive = true;
            ctx.output.info(`Acquired coordinator lease until ${lease.expiresAt}.`);
          } catch (err) {
            if (err instanceof LeaseConflictError && opts.takeover) {
              ctx.output.warn(
                `Taking over lease from ${err.lease.reviewerId} (${err.lease.daemonId})...`,
              );
              const transferred = await coordClient.transferLease(
                target.program,
                project.ship.id,
                {
                  targetDaemonId: coordDaemonId,
                  targetReviewerId: coordReviewerId,
                  force: true,
                  reason: "CLI --takeover",
                },
              );
              leaseActive = true;
              ctx.output.info(`Lease transferred until ${transferred.expiresAt}.`);

              try {
                const snap = (await coordClient.getProjectSnapshot(
                  target.program,
                  project.ship.id,
                )) as { latestSession?: AcpSession | null };
                if (snap.latestSession?.sessionId) {
                  remoteHandoffTranscript = await coordClient.getTranscript(
                    snap.latestSession.sessionId,
                  );
                  if (remoteHandoffTranscript.length > 0) {
                    ctx.output.info(
                      `Loaded ${remoteHandoffTranscript.length} prior transcript entries from coordinator.`,
                    );
                  }
                }
              } catch (snapErr) {
                ctx.output.warn(
                  `Could not fetch prior transcript from coordinator: ${snapErr instanceof Error ? snapErr.message : String(snapErr)}`,
                );
              }
            } else {
              throw err;
            }
          }

          heartbeatTimer = setInterval(() => {
            void coordClient
              ?.heartbeatLease(
                target.program,
                project.ship.id,
                coordDaemonId,
                "running",
                reg.leaseTtlMs,
              )
              .catch(() => {});
          }, reg.heartbeatIntervalMs);
        }
      }

      let auditStore: AuditStore | null = null;
      const acpStore = ctx.openAcpStore();
      try {
        const fingerprint = canUseCache
          ? computeAuditFingerprint({
              programSlug: target.program,
              project,
              commitSha,
              checkIds: selected.map((c) => c.id),
              decisions: decisionsIdentity,
            })
          : null;
        auditStore = ctx.openAuditStore();

        let bundle =
          fingerprint && shouldReadCache
            ? auditStore.getByFingerprint(fingerprint)?.bundle ?? null
            : null;

        if (bundle) {
          ctx.output.info(`Using cached static audit (${fingerprint!.slice(0, 12)}).`);
        } else {
          ctx.output.info(`Running ${selected.length} static checks...`);
          const results = await runChecks({
            checks: selected,
            project,
            program: target.program,
            repo,
            repoError,
            decisions,
            decisionsReason,
            subresources,
            timeoutMs: DEFAULT_CHECK_TIMEOUT_MS,
          });
          const demoRecipe = await detectDemoRecipe({ project, repo }).catch(() => null);
          const auditedBy =
            currentUser?.email || currentUser?.name || currentUser?.id || "ash-cli";
          bundle = buildAuditBundle({
            project,
            program: target.program,
            commitSha,
            auditedBy,
            sandboxMode: sandboxBackend && sandboxBackend !== "host" ? "container" : "host",
            checks: results,
            demoRecipe,
          });
          const hasError = results.some((r) => r.status === "error");
          if (fingerprint && !hasError) {
            auditStore.save({
              fingerprint,
              programSlug: target.program,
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

        if (coordClient && fingerprint) {
          try {
            await coordClient.uploadAudit({
              fingerprint,
              isPartial: false,
              bundle,
            });
            auditStore.markSynced(fingerprint);
          } catch (syncErr) {
            ctx.output.warn(
              `Could not sync audit to coordinator: ${syncErr instanceof Error ? syncErr.message : String(syncErr)}`,
            );
          }
        }

        const failedBlocking = getFailedBlockingChecks(bundle);
        let deterministicRejection:
          | {
              recommendation: ReturnType<typeof buildDeterministicRejection>;
              failedBlockingChecks: typeof failedBlocking;
            }
          | undefined;

        if (failedBlocking.length > 0 && !opts.forceAcp) {
          const remotePrefs = coordClient
            ? await coordClient.getPreferences().catch(() => null)
            : null;
          const rejectMessages =
            remotePrefs?.rejectMessages ?? resolveRejectMessagesConfig(config.rejectMessages);
          const rec = buildDeterministicRejection({
            programSlug: target.program,
            projectId: project.ship.id,
            commitSha,
            failedBlockingChecks: failedBlocking,
            rejectMessages,
          });

          if (!provider || !model) {
            acpStore.saveRecommendation(rec);
            if (coordClient) {
              try {
                await coordClient.uploadRecommendation({ recommendation: rec });
              } catch (syncErr) {
                ctx.output.warn(
                  `Could not sync deterministic rejection to coordinator: ${syncErr instanceof Error ? syncErr.message : String(syncErr)}`,
                );
              }
            }

            releaseStatus = "completed";
            ctx.output.info(
              `Skipped ACP triage: ${failedBlocking.length} blocking static check(s) failed and ACP is not configured.`,
            );
            ctx.output.data(
              {
                deterministic: true,
                audit: bundle,
                recommendation: rec,
                failedBlockingChecks: failedBlocking,
              },
              () =>
                [
                  `Deterministic rejection: ${bundle.projectId} (program: ${bundle.programSlug})`,
                  `Commit: ${bundle.commitSha.slice(0, 12)}`,
                  `Blocked by: ${failedBlocking.map((c) => `${c.title} (${c.checkId})`).join(", ")}`,
                  "",
                  "Draft note to maker:",
                  rec.draftNote,
                ].join("\n"),
            );
            return;
          }

          deterministicRejection = {
            recommendation: rec,
            failedBlockingChecks: failedBlocking,
          };
          ctx.output.info(
            `${failedBlocking.length} blocking static check(s) failed — running lightweight ACP check on deterministic rejection.`,
          );
        }

        if (!provider || !model) {
          throw new UsageError(
            "ACP provider and model must be configured (`ash acp set`) or passed via --provider and --model.",
          );
        }

        const mcpScriptPath = fileURLToPath(new URL("../../index.ts", import.meta.url));
        const ownerReviewerId = coordReviewerId;
        const ownerDaemonId = coordDaemonId;

        const [learningContext, reviewerComments] = coordClient
          ? await Promise.all([
              coordClient.getLearningContext(target.program).catch(() => null),
              coordClient.listReviewerComments(target.program, project.ship.id).catch(() => []),
            ])
          : [null, []];

        const result = await runTriage({
          provider,
          model,
          programSlug: target.program,
          project,
          audit: bundle,
          commitSha,
          repoPath: repo?.path ?? null,
          ownerReviewerId,
          ownerDaemonId,
          sandboxBackend,
          bottleName: effectiveBottle,
          configPathOverride: ctx.options.config,
          forceFresh: Boolean(opts.fresh || opts.takeover),
          timeoutMs: parseTimeoutMs(opts.timeout),
          remoteHandoffTranscript,
          reviewGuide: learningContext?.reviewGuide.content,
          styleProfile: learningContext?.styleProfile ?? null,
          reviewerComments,
          deterministicRejection,
          acpStore,
          mcpScriptPath,
          onStatus: (msg) => ctx.output.info(msg),
          onToolUpdate: (summary) => ctx.output.info(`[acp] ${summary}`),
          confirmUnsandboxed: promptAllowUnsandboxed,
        });

        if (coordClient) {
          try {
            const entries = acpStore.getTranscript(result.session.sessionId);
            if (entries.length > 0) {
              await coordClient.appendTranscript({
                sessionId: result.session.sessionId,
                entries,
              });
            }
            if (result.recommendation) {
              await coordClient.uploadRecommendation({
                recommendation: result.recommendation,
                session: result.session,
              });
            }
          } catch (syncErr) {
            ctx.output.warn(
              `Could not sync triage result to coordinator: ${syncErr instanceof Error ? syncErr.message : String(syncErr)}`,
            );
          }
        }

        releaseStatus = "completed";

        if (result.missingAcpChecks.length > 0) {
          ctx.output.warn(
            `ACP finished without recording: ${result.missingAcpChecks.join(", ")}`,
          );
        }

        ctx.output.data(result, formatTriageHuman);
      } finally {
        if (heartbeatTimer) clearInterval(heartbeatTimer);
        if (coordClient && leaseActive) {
          await coordClient
            .releaseLease(target.program, project.ship.id, coordDaemonId, releaseStatus)
            .catch(() => {});
        }
        auditStore?.close();
        acpStore.close();
      }
    });
}
