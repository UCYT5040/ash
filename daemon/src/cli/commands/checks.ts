import type { AuditBundle, CheckTier } from "@ash/shared";
import type { Command } from "commander";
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
import type { CheckDefinition, CheckSubresources, RepoHandle } from "../../checks/types";
import type { DecisionClient } from "../../decisions/types";
import { detectDemoRecipe } from "../../runner/detect-recipe";
import { UsageError, type CliContext } from "../context";
import { formatTable, truncate } from "../output";

interface ChecksListOptions {
  tier?: string;
}

interface CheckRunAllOptions {
  program?: string;
  only?: string;
  skip?: string;
  concurrency?: string;
  fetch?: boolean;
  cache?: boolean;
  timeout?: string;
  withSubresources?: boolean;
  offline?: boolean;
}

interface CheckRunOptions {
  program?: string;
  only?: string;
  skip?: string;
  repo?: string;
  fetch?: boolean;
  cache?: boolean;
  timeout?: string;
  withSubresources?: boolean;
}

function parseConcurrency(raw: string | undefined): number {
  if (raw === undefined) return 3;
  if (!/^\d+$/.test(raw)) {
    throw new UsageError(`--concurrency must be an integer between 1 and 16 (got "${raw}").`);
  }
  const value = Number.parseInt(raw, 10);
  if (value < 1 || value > 16) {
    throw new UsageError(`--concurrency must be between 1 and 16 (got "${raw}").`);
  }
  return value;
}
function parseTier(raw: string | undefined): CheckTier | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === "static" || raw === "runtime" || raw === "acp") {
    return raw;
  }
  throw new UsageError(`--tier must be "static", "runtime", or "acp" (got "${raw}").`);
}

function parseIdList(raw: string | undefined): string[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const ids = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return ids.length > 0 ? ids : undefined;
}

function parseTimeoutMs(raw: string | undefined): number {
  if (raw === undefined) {
    return DEFAULT_CHECK_TIMEOUT_MS;
  }
  if (!/^\d+$/.test(raw)) {
    throw new UsageError(`--timeout must be a positive integer in milliseconds (got "${raw}").`);
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new UsageError(`--timeout must be a positive integer in milliseconds (got "${raw}").`);
  }
  return value;
}

function formatChecksListHuman(checks: readonly CheckDefinition[]): string {
  if (checks.length === 0) {
    return "No checks registered.";
  }
  const rows = checks.map((check) => [
    check.id,
    check.tier,
    check.severity,
    check.requires?.join(", ") || "-",
    check.title,
  ]);
  return formatTable(["ID", "TIER", "SEVERITY", "REQUIRES", "TITLE"], rows);
}

function formatAuditBundleHuman(bundle: AuditBundle): string {
  const lines: string[] = [
    `Audit: ${bundle.projectId} (program: ${bundle.programSlug})`,
    `Commit: ${bundle.commitSha ? bundle.commitSha.slice(0, 12) : "(none)"} | Audited by: ${bundle.auditedBy}`,
    "",
  ];

  if (bundle.checks.length === 0) {
    lines.push("No checks ran.");
  } else {
    const rows = bundle.checks.map((check) => [
      check.status.toUpperCase(),
      check.severity,
      check.checkId,
      `${check.durationMs}ms`,
      truncate(check.summary, 64),
    ]);
    lines.push(formatTable(["STATUS", "SEVERITY", "CHECK", "TIME", "SUMMARY"], rows));
  }

  const counts = {
    pass: 0,
    fail: 0,
    warn: 0,
    skip: 0,
    error: 0,
  };
  for (const check of bundle.checks) {
    counts[check.status] += 1;
  }
  if (bundle.demoRecipe) {
    lines.push(
      `Demo recipe: ${bundle.demoRecipe.kind} / ${bundle.demoRecipe.launchMode ?? "-"} (${bundle.demoRecipe.source}, confidence: ${bundle.demoRecipe.confidence ?? "medium"})${bundle.demoRecipe.url ? ` — ${bundle.demoRecipe.url}` : bundle.demoRecipe.startCmd ? ` — ${bundle.demoRecipe.startCmd}` : ""}`,
    );
  }
  lines.push("");
  lines.push(
    `Summary: ${counts.pass} pass, ${counts.fail} fail, ${counts.warn} warn, ${counts.skip} skip, ${counts.error} error`,
  );
  return lines.join("\n");
}

export function registerChecksCommands(
  program: Command,
  getContext: () => CliContext,
): void {
  const checks = program.command("checks").description("List and inspect available audit checks");

  checks
    .command("list")
    .description("List registered audit checks")
    .option("--tier <tier>", "filter by tier: static, runtime, or acp")
    .action((opts: ChecksListOptions) => {
      const ctx = getContext();
      const tier = parseTier(opts.tier);
      const selected = selectChecks({ tier });
      const serializable = selected.map((check) => ({
        id: check.id,
        title: check.title,
        description: check.description ?? null,
        tier: check.tier,
        severity: check.severity,
        requires: check.requires ? [...check.requires] : [],
      }));
      ctx.output.data(serializable, () => formatChecksListHuman(selected));
    });

  checks
    .command("run-all")
    .description("Run static checks (without ACP triage) on every queued submission in enrolled program(s)")
    .option("-p, --program <slugs>", "comma-separated program slug(s) (defaults to daemon.enrolledPrograms or defaultProgram)")
    .option("--concurrency <n>", "number of submissions to check in parallel (1-16, default: 3)")
    .option("--only <ids>", "comma-separated check IDs to run")
    .option("--skip <ids>", "comma-separated check IDs to skip")
    .option("--no-fetch", "reuse cached repositories without running git fetch")
    .option("--no-cache", "ignore cached audit results and re-run checks")
    .option("--timeout <ms>", `per-check timeout in milliseconds (default: ${DEFAULT_CHECK_TIMEOUT_MS})`)
    .option("--with-subresources", "fetch timeline, makers, and README before running checks")
    .option("--offline", "skip uploading audit bundles to the coordinator")
    .action(async (opts: CheckRunAllOptions) => {
      const ctx = getContext();
      const selected = selectChecks({
        tier: "static",
        only: parseIdList(opts.only),
        skip: parseIdList(opts.skip),
      });
      const timeoutMs = parseTimeoutMs(opts.timeout);
      const concurrency = parseConcurrency(opts.concurrency);
      const isPartial = Boolean(opts.only || opts.skip);
      const shouldReadCache = opts.cache !== false;

      const [config, adapter, currentUser] = await Promise.all([
        ctx.loadConfig(),
        ctx.getAriAdapter(),
        ctx.getAriAdapter().then((a) => a.getCurrentUser().catch(() => null)),
      ]);

      const explicitPrograms = parseIdList(opts.program);
      const programs =
        explicitPrograms && explicitPrograms.length > 0
          ? explicitPrograms
          : config.daemon?.enrolledPrograms && config.daemon.enrolledPrograms.length > 0
            ? config.daemon.enrolledPrograms
            : config.defaultProgram
              ? [config.defaultProgram]
              : [];

      if (programs.length === 0) {
        throw new UsageError(
          "No programs specified. Pass --program <slug> or enroll programs in daemon config.",
        );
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
          ctx.output.info(
            `Decisions provider enabled: ${resolution.client.provider} (${resolution.client.model})`,
          );
        } else {
          ctx.output.warn(decisionsReason ?? "No decision provider configured.");
        }
      }

      let coordClient = null as Awaited<ReturnType<CliContext["getCoordinatorClient"]>>["client"];
      if (!opts.offline) {
        const coordRes = await ctx.getCoordinatorClient();
        coordClient = coordRes.client;
        if (coordClient) {
          ctx.output.info(`Coordinator sync enabled: ${coordRes.config?.url}`);
        } else if (coordRes.reason) {
          ctx.output.warn(`Coordinator sync disabled: ${coordRes.reason}`);
        }
      }

      const targets: Array<{ programSlug: string; projectId: string; title: string }> = [];
      for (const programSlug of programs) {
        const seen = new Set<string>();
        let page = 1;
        while (true) {
          const queue = await adapter.getQueue(programSlug, { page, sort: "oldest" });
          let added = 0;
          for (const row of queue.rows) {
            if (seen.has(row.id)) continue;
            seen.add(row.id);
            targets.push({ programSlug, projectId: row.id, title: row.title });
            added += 1;
          }
          if (added === 0 || seen.size >= queue.total) break;
          page += 1;
        }
      }

      ctx.output.info(
        `Running ${selected.length} static checks across ${targets.length} project(s) (concurrency=${concurrency})...`,
      );

      const auditStore = ctx.openAuditStore();
      const auditedBy =
        currentUser?.email || currentUser?.name || currentUser?.id || "ash-cli";

      type ItemSummary = {
        programSlug: string;
        projectId: string;
        title: string;
        cached: boolean;
        synced: boolean;
        pass: number;
        warn: number;
        fail: number;
        skip: number;
        error: number;
        screenshotStatus: string | null;
        runError?: string;
      };

      const summaries: ItemSummary[] = new Array(targets.length);
      let cursor = 0;
      let done = 0;

      const worker = async () => {
        while (true) {
          const idx = cursor++;
          if (idx >= targets.length) break;
          const target = targets[idx]!;
          try {
            const project = await adapter.getProject(target.programSlug, target.projectId);
            const subresources: CheckSubresources = {};
            if (opts.withSubresources) {
              const [timelineRes, makersRes, readmeRes] = await Promise.allSettled([
                adapter.getTimeline(target.programSlug, target.projectId),
                adapter.getMakers(target.programSlug, target.projectId),
                adapter.getReadme(target.programSlug, target.projectId),
              ]);
              if (timelineRes.status === "fulfilled") subresources.timeline = timelineRes.value;
              if (makersRes.status === "fulfilled") subresources.makers = makersRes.value;
              if (readmeRes.status === "fulfilled") subresources.readme = readmeRes.value;
            }

            let repo: RepoHandle | null = null;
            let repoError: string | undefined;
            if (checksRequireRepo(selected)) {
              try {
                repo = await ensureRepoCloned(project.ship.repoUrl, {
                  fetch: opts.fetch !== false,
                });
              } catch (err) {
                repoError = err instanceof Error ? err.message : String(err);
              }
            }

            const commitSha =
              repo?.commitSha || project.evidence.commits[0]?.hash || "unknown";
            const fingerprint = computeAuditFingerprint({
              programSlug: target.programSlug,
              project,
              commitSha,
              checkIds: selected.map((c) => c.id),
              decisions: decisionsIdentity,
            });

            let cached = false;
            let bundle = shouldReadCache
              ? auditStore.getByFingerprint(fingerprint)?.bundle ?? null
              : null;

            if (bundle) {
              cached = true;
            } else {
              const results = await runChecks({
                checks: selected,
                project,
                program: target.programSlug,
                repo,
                repoError,
                decisions,
                decisionsReason,
                subresources,
                timeoutMs,
              });
              const demoRecipe = await detectDemoRecipe({ project, repo }).catch(() => null);
              bundle = buildAuditBundle({
                project,
                program: target.programSlug,
                commitSha,
                auditedBy,
                sandboxMode: "host",
                checks: results,
                demoRecipe,
              });
              if (!results.some((r) => r.status === "error")) {
                auditStore.save({
                  fingerprint,
                  programSlug: target.programSlug,
                  projectId: project.ship.id,
                  commitSha,
                  shipVersion: project.ship.version,
                  ingestVersion: project.ship.ingestVersion,
                  snapshotVersion: project.snapshot.version,
                  auditedAt: bundle.auditedAt,
                  auditedBy: bundle.auditedBy,
                  isPartial,
                  bundle,
                  syncedAt: null,
                });
              }
            }

            let synced = false;
            if (coordClient) {
              try {
                await coordClient.uploadAudit({ fingerprint, isPartial, bundle });
                auditStore.markSynced(fingerprint);
                synced = true;
              } catch {
                synced = false;
              }
            }

            const counts = { pass: 0, warn: 0, fail: 0, skip: 0, error: 0 };
            for (const c of bundle.checks) counts[c.status] += 1;
            const screenshot = bundle.checks.find((c) => c.checkId === "screenshot-shows-program");
            summaries[idx] = {
              programSlug: target.programSlug,
              projectId: target.projectId,
              title: project.ship.title,
              cached,
              synced,
              ...counts,
              screenshotStatus: screenshot ? screenshot.status : null,
            };
          } catch (err) {
            summaries[idx] = {
              programSlug: target.programSlug,
              projectId: target.projectId,
              title: target.title,
              cached: false,
              synced: false,
              pass: 0,
              warn: 0,
              fail: 0,
              skip: 0,
              error: 1,
              screenshotStatus: null,
              runError: err instanceof Error ? err.message : String(err),
            };
          } finally {
            done += 1;
            const s = summaries[idx]!;
            ctx.output.info(
              `[${done}/${targets.length}] ${s.projectId} ${truncate(s.title, 36)} — ${s.runError ? `ERROR: ${s.runError}` : `${s.cached ? "cached " : ""}${s.pass}p/${s.warn}w/${s.fail}f/${s.skip}s/${s.error}e shot=${s.screenshotStatus ?? "-"}${coordClient ? (s.synced ? " synced" : " unsynced") : ""}`}`,
            );
          }
        }
      };

      try {
        await Promise.all(
          Array.from({ length: Math.min(concurrency, Math.max(1, targets.length)) }, () =>
            worker(),
          ),
        );
      } finally {
        auditStore.close();
      }

      const totals = {
        projects: summaries.length,
        cached: summaries.filter((s) => s.cached).length,
        synced: summaries.filter((s) => s.synced).length,
        failedRuns: summaries.filter((s) => Boolean(s.runError)).length,
        projectsWithFail: summaries.filter((s) => s.fail > 0).length,
        projectsWithWarn: summaries.filter((s) => s.warn > 0).length,
        projectsWithError: summaries.filter((s) => s.error > 0).length,
        screenshotPass: summaries.filter((s) => s.screenshotStatus === "pass").length,
        screenshotWarn: summaries.filter((s) => s.screenshotStatus === "warn").length,
        screenshotFail: summaries.filter((s) => s.screenshotStatus === "fail").length,
        screenshotSkip: summaries.filter((s) => s.screenshotStatus === "skip").length,
        screenshotError: summaries.filter((s) => s.screenshotStatus === "error").length,
      };

      ctx.output.data({ totals, summaries }, () => {
        const rows = summaries.map((s) => [
          s.projectId,
          truncate(s.title, 28),
          s.runError ? "ERR" : `${s.pass}/${s.warn}/${s.fail}/${s.skip}/${s.error}`,
          s.screenshotStatus ?? "-",
          s.cached ? "yes" : "no",
          coordClient ? (s.synced ? "yes" : "no") : "-",
        ]);
        return [
          formatTable(["ID", "TITLE", "P/W/F/S/E", "SCREENSHOT", "CACHE", "SYNC"], rows),
          "",
          `Totals: ${totals.projects} projects (${totals.cached} cached, ${totals.synced} synced, ${totals.projectsWithFail} with fail, ${totals.projectsWithWarn} with warn, ${totals.projectsWithError} with error, ${totals.failedRuns} run errors)`,
          `Screenshot check: ${totals.screenshotPass} pass, ${totals.screenshotWarn} warn, ${totals.screenshotFail} fail, ${totals.screenshotSkip} skip, ${totals.screenshotError} error`,
        ].join("\n");
      });
    });

  program
    .command("check <id>")
    .description("Run static checks against an Ari submission (<id>, <program>/<id>, or full URL)")
    .option("-p, --program <slug>", "program slug (falls back to config.defaultProgram)")
    .option("--only <ids>", "comma-separated check IDs to run")
    .option("--skip <ids>", "comma-separated check IDs to skip")
    .option("--repo <localPath>", "use an existing local git checkout instead of cloning")
    .option("--no-fetch", "reuse cached repository without running git fetch")
    .option("--no-cache", "ignore cached audit results and re-run checks")
    .option("--timeout <ms>", `per-check timeout in milliseconds (default: ${DEFAULT_CHECK_TIMEOUT_MS})`)
    .option("--with-subresources", "fetch timeline, makers, and README before running checks")
    .action(async (targetInput: string, opts: CheckRunOptions) => {
      const ctx = getContext();
      const selected = selectChecks({
        tier: "static",
        only: parseIdList(opts.only),
        skip: parseIdList(opts.skip),
      });
      const timeoutMs = parseTimeoutMs(opts.timeout);

      const [config, baseUrl, adapter] = await Promise.all([
        ctx.loadConfig(),
        ctx.getBaseUrl(),
        ctx.getAriAdapter(),
      ]);

      const defaultProgram = opts.program?.trim() || config.defaultProgram;
      const target = parseProjectTarget(targetInput, defaultProgram, baseUrl);

      const [project, currentUser] = await Promise.all([
        adapter.getProject(target.program, target.id),
        adapter.getCurrentUser().catch(() => null),
      ]);

      const subresources: CheckSubresources = {};
      if (opts.withSubresources) {
        const [timelineRes, makersRes, readmeRes] = await Promise.allSettled([
          adapter.getTimeline(target.program, target.id),
          adapter.getMakers(target.program, target.id),
          adapter.getReadme(target.program, target.id),
        ]);
        if (timelineRes.status === "fulfilled") {
          subresources.timeline = timelineRes.value;
        } else {
          ctx.output.warn(
            `Failed to fetch timeline: ${timelineRes.reason instanceof Error ? timelineRes.reason.message : String(timelineRes.reason)}`,
          );
        }
        if (makersRes.status === "fulfilled") {
          subresources.makers = makersRes.value;
        } else {
          ctx.output.warn(
            `Failed to fetch makers: ${makersRes.reason instanceof Error ? makersRes.reason.message : String(makersRes.reason)}`,
          );
        }
        if (readmeRes.status === "fulfilled") {
          subresources.readme = readmeRes.value;
        } else {
          ctx.output.warn(
            `Failed to fetch readme: ${readmeRes.reason instanceof Error ? readmeRes.reason.message : String(readmeRes.reason)}`,
          );
        }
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

      const commitSha =
        repo?.commitSha || project.evidence.commits[0]?.hash || "unknown";
      const isPartial = Boolean(opts.only || opts.skip);
      const canUseCache = !opts.repo;
      const shouldReadCache = canUseCache && opts.cache !== false;

      let auditStore: AuditStore | null = null;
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

        if (canUseCache) {
          auditStore = ctx.openAuditStore();
        }

        if (auditStore && fingerprint && shouldReadCache) {
          const cached = auditStore.getByFingerprint(fingerprint);
          if (cached) {
            ctx.output.info(
              `Using cached audit (${fingerprint.slice(0, 12)}, audited ${cached.auditedAt}). Pass --no-cache to re-run.`,
            );
            ctx.output.data(cached.bundle, formatAuditBundleHuman);
            return;
          }
        }

        const results = await runChecks({
          checks: selected,
          project,
          program: target.program,
          repo,
          repoError,
          decisions,
          decisionsReason,
          subresources,
          timeoutMs,
        });

        const auditedBy =
          currentUser?.email || currentUser?.name || currentUser?.id || "ash-cli";

        const demoRecipe = await detectDemoRecipe({ project, repo }).catch(() => null);

        const bundle = buildAuditBundle({
          project,
          program: target.program,
          commitSha,
          auditedBy,
          sandboxMode: "host",
          checks: results,
          demoRecipe,
        });

        const hasError = results.some((result) => result.status === "error");
        if (auditStore && fingerprint && !hasError) {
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
            isPartial,
            bundle,
            syncedAt: null,
          });
        }

        ctx.output.data(bundle, formatAuditBundleHuman);
      } finally {
        auditStore?.close();
      }
    });
}
