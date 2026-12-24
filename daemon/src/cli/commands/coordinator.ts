import { randomBytes } from "node:crypto";
import os from "node:os";
import readline from "node:readline/promises";
import type { Command } from "commander";
import {
  deleteCoordinatorToken,
  saveCoordinatorToken,
} from "../../config/credentials";
import {
  normalizeBaseUrl,
  resolveCoordinatorConfig,
  writeConfig,
} from "../../config/store";
import { CoordinatorClient } from "../../coordinator/client";
import { UsageError, type CliContext } from "../context";
import { formatTable } from "../output";

interface CoordinatorLoginOptions {
  url?: string;
  reviewer?: string;
  daemonId?: string;
  token?: string;
}

interface CoordinatorLeasesOptions {
  program?: string;
}

interface CoordinatorTransferOptions {
  toDaemon: string;
  toReviewer: string;
  force?: boolean;
  reason?: string;
}

function generateDaemonId(): string {
  const host = os.hostname().toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 24) || "host";
  return `daemon-${host}-${randomBytes(3).toString("hex")}`;
}

async function promptLine(label: string): Promise<string> {
  if (!process.stdin.isTTY) {
    throw new UsageError(`${label} is required in non-interactive mode.`);
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (await rl.question(`${label}: `)).trim();
  } finally {
    rl.close();
  }
}

export function registerCoordinatorCommands(
  program: Command,
  getContext: () => CliContext,
): void {
  const coord = program
    .command("coordinator")
    .description("Connect to an ASH SvelteKit coordinator for multi-reviewer leases and sync");

  coord
    .command("login")
    .description("Configure coordinator URL, reviewer ID, daemon ID, and per-reviewer token")
    .option("--url <url>", "coordinator base URL")
    .option("--reviewer <id>", "reviewer ID matching the issued token")
    .option("--daemon-id <id>", "override daemon ID")
    .option("--token <token>", "per-reviewer bearer token (prefer interactive prompt)")
    .action(async (opts: CoordinatorLoginOptions) => {
      const ctx = getContext();
      const config = await ctx.loadConfig();

      const rawUrl = opts.url?.trim() || config.coordinator?.url || (await promptLine("Coordinator URL"));
      const url = normalizeBaseUrl(rawUrl);

      const reviewerId =
        opts.reviewer?.trim() ||
        config.coordinator?.reviewerId ||
        (await promptLine("Reviewer ID"));
      if (!reviewerId) throw new UsageError("Reviewer ID cannot be empty.");

      const daemonId =
        opts.daemonId?.trim() ||
        config.coordinator?.daemonId ||
        generateDaemonId();

      const token = opts.token?.trim() || (await promptLine("Reviewer token"));
      if (!token) throw new UsageError("Coordinator token cannot be empty.");

      ctx.output.info(`Verifying token against ${url}...`);
      const client = new CoordinatorClient({ baseUrl: url, token });
      const reg = await client.register({
        daemonId,
        reviewerId,
        version: "0.1.0",
        platform: process.platform,
        sandboxMode: config.runner?.backend === "host" ? "host" : "container",
        programs: config.defaultProgram ? [config.defaultProgram] : [],
      });

      const saved = await saveCoordinatorToken(token);
      if (saved.warning) ctx.output.warn(saved.warning);

      await writeConfig(
        {
          ...config,
          coordinator: { url, daemonId, reviewerId },
        },
        ctx.getConfigPath(),
      );

      ctx.output.data(
        { ok: true, url, daemonId, reviewerId, backend: saved.backend, register: reg },
        () =>
          `Connected to coordinator ${url} as ${reviewerId} (${daemonId}); token stored in ${saved.backend}.`,
      );
    });

  coord
    .command("status")
    .description("Show coordinator configuration and token source")
    .action(async () => {
      const ctx = getContext();
      const resolution = await ctx.getCoordinatorClient();
      const config = await ctx.loadConfig();
      const resolved = resolveCoordinatorConfig(config);

      ctx.output.data(
        {
          configured: Boolean(resolution.client),
          url: resolved?.url ?? null,
          daemonId: resolved?.daemonId ?? null,
          reviewerId: resolved?.reviewerId ?? null,
          tokenSource: resolution.credential?.source ?? null,
          reason: resolution.reason ?? null,
        },
        () => {
          if (!resolution.client || !resolved) {
            return resolution.reason ?? "Coordinator is not configured.";
          }
          return [
            `Coordinator: ${resolved.url}`,
            `Reviewer: ${resolved.reviewerId}`,
            `Daemon ID: ${resolved.daemonId}`,
            `Token source: ${resolution.credential?.source ?? "unknown"}`,
          ].join("\n");
        },
      );
    });

  coord
    .command("logout")
    .description("Remove coordinator token and clear coordinator config")
    .action(async () => {
      const ctx = getContext();
      const config = await ctx.loadConfig();
      const del = await deleteCoordinatorToken();
      for (const w of del.warnings) ctx.output.warn(w);

      const next = { ...config };
      delete next.coordinator;
      await writeConfig(next, ctx.getConfigPath());

      ctx.output.data(
        { ok: true, ...del },
        () => "Cleared coordinator configuration and stored token.",
      );
    });

  coord
    .command("leases")
    .description("List active daemon leases and reviewer claims")
    .option("-p, --program <slug>", "filter by program slug/ID")
    .action(async (opts: CoordinatorLeasesOptions) => {
      const ctx = getContext();
      const resolution = await ctx.getCoordinatorClient();
      if (!resolution.client) {
        throw new UsageError(resolution.reason ?? "Coordinator is not configured.");
      }

      const assignments = await resolution.client.listAssignments(opts.program);
      ctx.output.data(assignments, () => {
        if (assignments.length === 0) return "No leases or reviewer claims recorded.";
        return formatTable(
          ["PROJECT", "PROGRAM", "LEASE", "LEASE BY", "EXPIRES", "CLAIM"],
          assignments.map((a) => [
            a.projectId,
            a.programSlug,
            a.daemonLease?.status ?? "-",
            a.daemonLease ? `${a.daemonLease.reviewerId} (${a.daemonLease.daemonId})` : "-",
            a.daemonLease?.expiresAt ?? "-",
            a.reviewerClaim ? a.reviewerClaim.reviewerId : "-",
          ]),
        );
      });
    });

  coord
    .command("transfer <target>")
    .description("Transfer a project daemon lease (<program>/<projectId>)")
    .requiredOption("--to-daemon <id>", "target daemon ID")
    .requiredOption("--to-reviewer <id>", "target reviewer ID")
    .option("--force", "force transfer even if held by another active reviewer")
    .option("--reason <text>", "reason for transfer")
    .action(async (target: string, opts: CoordinatorTransferOptions) => {
      const ctx = getContext();
      const resolution = await ctx.getCoordinatorClient();
      if (!resolution.client) {
        throw new UsageError(resolution.reason ?? "Coordinator is not configured.");
      }
      const slash = target.indexOf("/");
      if (slash <= 0 || slash === target.length - 1) {
        throw new UsageError(`Target must be "<program>/<projectId>" (got "${target}").`);
      }
      const programSlug = target.slice(0, slash);
      const projectId = target.slice(slash + 1);

      const lease = await resolution.client.transferLease(programSlug, projectId, {
        targetDaemonId: opts.toDaemon,
        targetReviewerId: opts.toReviewer,
        force: Boolean(opts.force),
        ...(opts.reason ? { reason: opts.reason } : {}),
      });

      ctx.output.data(
        lease,
        () =>
          `Transferred ${programSlug}/${projectId} to ${lease.reviewerId} (${lease.daemonId}) until ${lease.expiresAt}.`,
      );
    });
}
