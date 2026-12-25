import {
  AuditBundleSchema,
  CheckResultSchema,
  type AriProject,
  type AuditBundle,
  type CheckResult,
  type DemoRecipe,
} from "@ash/shared";
import type { DecisionClient } from "../decisions/types";
import type {
  CheckDefinition,
  CheckRequirement,
  CheckSubresources,
  RepoHandle,
} from "./types";

export const DEFAULT_CHECK_TIMEOUT_MS = 30_000;

export interface RunChecksOptions {
  checks: readonly CheckDefinition[];
  project: AriProject;
  program: string;
  repo: RepoHandle | null;
  repoError?: string;
  decisions?: DecisionClient | null;
  decisionsReason?: string;
  subresources?: CheckSubresources;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface BuildAuditBundleOptions {
  project: AriProject;
  program: string;
  commitSha: string;
  auditedBy: string;
  sandboxMode?: "container" | "host";
  checks: readonly CheckResult[];
  demoRecipe?: DemoRecipe | null;
  auditedAt?: Date;
}

function createCheckSignal(
  timeoutMs: number,
  parentSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Check timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new Error("Audit aborted"));
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      onParentAbort();
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (parentSignal) {
        parentSignal.removeEventListener("abort", onParentAbort);
      }
    },
  };
}

function checkMissingRequirement(
  requires: readonly CheckRequirement[],
  repo: RepoHandle | null,
  repoError: string | undefined,
  decisions: DecisionClient | null,
  decisionsReason: string | undefined,
  subresources: CheckSubresources,
): { status: "skip" | "error"; summary: string } | null {
  for (const req of requires) {
    if (req === "repo") {
      if (repoError) {
        return {
          status: "error",
          summary: `Repository unavailable: ${repoError}`,
        };
      }
      if (!repo) {
        return {
          status: "skip",
          summary: "Skipped: repository was not cloned.",
        };
      }
    } else if (req === "decisions") {
      if (!decisions) {
        return {
          status: "skip",
          summary:
            decisionsReason ??
            "Skipped: no decision provider configured (run `ash decisions login`).",
        };
      }
    } else if (!subresources[req]) {
      return {
        status: "skip",
        summary: `Skipped: sub-resource "${req}" was not loaded (pass --with-subresources).`,
      };
    }
  }
  return null;
}

async function executeOneCheck(
  check: CheckDefinition,
  options: RunChecksOptions,
): Promise<CheckResult> {
  const subresources = options.subresources ?? {};
  const decisions = options.decisions ?? null;
  const missing = checkMissingRequirement(
    check.requires ?? [],
    options.repo,
    options.repoError,
    decisions,
    options.decisionsReason,
    subresources,
  );
  if (missing) {
    return CheckResultSchema.parse({
      checkId: check.id,
      title: check.title,
      status: missing.status,
      severity: check.severity,
      tier: check.tier,
      summary: missing.summary,
      durationMs: 0,
    });
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
  const { signal, cleanup, didTimeout } = createCheckSignal(timeoutMs, options.signal);
  const start = performance.now();

  try {
    const runPromise = Promise.resolve().then(() =>
      check.run({
        project: options.project,
        program: options.program,
        repo: options.repo,
        decisions,
        decisionsReason: options.decisionsReason,
        subresources,
        signal,
      }),
    );

    const outcome = await new Promise<Awaited<ReturnType<CheckDefinition["run"]>>>(
      (resolve, reject) => {
        const onAbort = () => {
          reject(
            didTimeout()
              ? new Error(`Check timed out after ${timeoutMs}ms`)
              : new Error("Check aborted"),
          );
        };

        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });

        runPromise.then(
          (val) => {
            signal.removeEventListener("abort", onAbort);
            resolve(val);
          },
          (err) => {
            signal.removeEventListener("abort", onAbort);
            reject(err);
          },
        );
      },
    );

    const durationMs = Math.max(0, Math.round(performance.now() - start));
    return CheckResultSchema.parse({
      checkId: check.id,
      title: check.title,
      status: outcome.status,
      severity: outcome.severity ?? check.severity,
      tier: check.tier,
      summary: outcome.summary,
      ...(outcome.evidence ? { evidence: outcome.evidence } : {}),
      durationMs,
    });
  } catch (err) {
    const durationMs = Math.max(0, Math.round(performance.now() - start));
    return CheckResultSchema.parse({
      checkId: check.id,
      title: check.title,
      status: "error",
      severity: check.severity,
      tier: check.tier,
      summary: err instanceof Error ? err.message : String(err),
      durationMs,
    });
  } finally {
    cleanup();
  }
}

export function checksRequireRepo(checks: readonly CheckDefinition[]): boolean {
  return checks.some((check) => check.requires?.includes("repo"));
}

export function checksRequireDecisions(checks: readonly CheckDefinition[]): boolean {
  return checks.some(
    (check) =>
      check.requires?.includes("decisions") || check.optionalRequires?.includes("decisions"),
  );
}

export async function runChecks(options: RunChecksOptions): Promise<CheckResult[]> {
  return await Promise.all(options.checks.map((check) => executeOneCheck(check, options)));
}

export function buildAuditBundle(options: BuildAuditBundleOptions): AuditBundle {
  return AuditBundleSchema.parse({
    projectId: options.project.ship.id,
    programSlug: options.program,
    commitSha: options.commitSha,
    auditedAt: (options.auditedAt ?? new Date()).toISOString(),
    auditedBy: options.auditedBy,
    sandboxMode: options.sandboxMode ?? "host",
    checks: [...options.checks],
    demoRecipe: options.demoRecipe ?? null,
    artifacts: [],
  });
}
