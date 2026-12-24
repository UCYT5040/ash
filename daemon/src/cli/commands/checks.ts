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
