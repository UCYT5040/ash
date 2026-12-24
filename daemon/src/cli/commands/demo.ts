import type { DemoLaunchMode } from "@ash/shared";
import type { Command } from "commander";
import { parseProjectTarget } from "../../ari/adapter";
import {
  resolveRunnerConfig,
  runnerBackendSchema,
  type RunnerBackendOption,
} from "../../config/store";
import { DemoLauncher } from "../../runner/demo-launcher";
import type { DemoRecord } from "../../runner/demo-store";
import { detectEnvironment } from "../../runner/platform";
import { resolveCommandRunner } from "../../runner/resolve";
import { UsageError, type CliContext } from "../context";
import { formatTable } from "../output";

interface DemoStartOptions {
  program?: string;
  sandbox?: string;
  image?: string;
  url?: string;
  cmd?: string;
  launchMode?: string;
  cli?: boolean;
  clipboardOnly?: boolean;
  needsSudo?: boolean;
  network?: string;
  port?: string;
  repo?: string;
}

interface DemoStopOptions {
  program?: string;
}

interface DemoStatusOptions {
  program?: string;
}

function parseLaunchMode(raw: string): DemoLaunchMode {
  if (raw === "browser" || raw === "terminal" || raw === "gui" || raw === "none") {
    return raw;
  }
  throw new UsageError(
    `--launch-mode must be "browser", "terminal", "gui", or "none" (got "${raw}").`,
  );
}

function parseSandbox(raw: string | undefined): RunnerBackendOption | undefined {
  if (raw === undefined) return undefined;
  const parsed = runnerBackendSchema.safeParse(raw);
  if (!parsed.success) {
    throw new UsageError(`--sandbox must be "auto", "podman", "docker", or "host" (got "${raw}").`);
  }
  return parsed.data;
}

function parseNetwork(raw: string | undefined): "none" | "bridge" | undefined {
  if (raw === undefined) return undefined;
  if (raw === "none" || raw === "bridge") return raw;
  throw new UsageError(`--network must be "none" or "bridge" (got "${raw}").`);
}

function parsePort(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new UsageError(`--port must be a valid TCP port (got "${raw}").`);
  }
  const value = Number.parseInt(raw, 10);
  if (value < 1 || value > 65535) {
    throw new UsageError(`--port must be between 1 and 65535 (got "${raw}").`);
  }
  return value;
}

function formatDemoRecordsHuman(records: readonly DemoRecord[]): string {
  if (records.length === 0) {
    return "No demos tracked.";
  }
  return formatTable(
    ["PROJECT", "PROGRAM", "STATUS", "MODE", "BACKEND", "TARGET"],
    records.map((r) => [
      r.projectId,
      r.programSlug,
      r.state.status,
      r.state.launchMode ?? "-",
      r.backend ?? "-",
      r.state.url ?? r.commandLine ?? "-",
    ]),
  );
}

export function registerDemoCommands(
  program: Command,
  getContext: () => CliContext,
): void {
  const demo = program
    .command("demo")
    .description("Launch, inspect, and stop isolated project demos");

  demo
    .command("start <id>")
    .description("Start a demo for an Ari submission (<id>, <program>/<id>, or full URL)")
    .option("-p, --program <slug>", "program slug (falls back to config.defaultProgram)")
    .option("--sandbox <backend>", "execution backend: auto, podman, docker, or host")
    .option("--image <image>", "override container image")
    .option("--url <url>", "override demo URL (for browser launches or registry image detection)")
    .option("--cmd <command>", "command to execute for terminal/gui demos")
    .option("--launch-mode <mode>", "launch mode: browser, terminal, gui, or none")
    .option("--cli", "treat terminal demo as a CLI (--help -> --version -> main -> clipboard)")
    .option("--clipboard-only", "copy CLI command to clipboard and open an empty terminal")
    .option("--needs-sudo", "command requires sudo; copy to clipboard instead of auto-running")
    .option("--network <mode>", "container network mode: none or bridge")
    .option("--port <n>", "bind container port on 127.0.0.1")
    .option("--repo <localPath>", "local repository checkout directory (for terminal/gui demos)")
    .action(async (targetInput: string, opts: DemoStartOptions) => {
      const ctx = getContext();
      const [config, baseUrl] = await Promise.all([ctx.loadConfig(), ctx.getBaseUrl()]);
      const target = parseProjectTarget(
        targetInput,
        opts.program?.trim() || config.defaultProgram,
        baseUrl,
      );

      const runnerConfig = resolveRunnerConfig(config);
      const backendOverride = parseSandbox(opts.sandbox);
      const network = parseNetwork(opts.network);
      const port = parsePort(opts.port);

      let url = opts.url?.trim();
      let launchMode: DemoLaunchMode;
      if (opts.launchMode) {
        launchMode = parseLaunchMode(opts.launchMode);
      } else if (opts.cmd) {
        launchMode = "terminal";
      } else if (url) {
        launchMode = "browser";
      } else {
        // Fetch Ari project to discover demoUrl when no explicit mode/url/cmd was supplied.
        const adapter = await ctx.getAriAdapter();
        const project = await adapter.getProject(target.program, target.id);
        url = project.ship.demoUrl?.trim() || undefined;
        launchMode = url ? "browser" : "none";
      }

      let runner;
      if (launchMode === "terminal" || launchMode === "gui") {
        runner = resolveCommandRunner({ backendOverride, runnerConfig });
        if (runner.backend === "host") {
          ctx.output.warn("Running demo directly on the host (no container isolation).");
        }
      }

      const env = detectEnvironment({ preferredTerminal: runnerConfig.terminal });
      const store = ctx.openDemoStore();
      try {
        const launcher = new DemoLauncher(store);
        const result = await launcher.startDemo({
          programSlug: target.program,
          projectId: target.id,
          launchMode,
          url,
          command: opts.cmd,
          cwd: opts.repo,
          runner,
          image: opts.image,
          network,
          ports: port ? [port] : undefined,
          isCli: Boolean(opts.cli),
          clipboardOnly: Boolean(opts.clipboardOnly),
          needsSudo: Boolean(opts.needsSudo),
          env,
        });

        ctx.output.data(
          { ...result.record.state, backend: result.record.backend, note: result.note ?? null },
          () => {
            const lines = [formatDemoRecordsHuman([result.record])];
            if (result.note) lines.push(result.note);
            return lines.join("\n");
          },
        );
      } finally {
        store.close();
      }
    });

  demo
    .command("stop <id>")
    .description("Stop a running demo and clean up its container and scratch directory")
    .option("-p, --program <slug>", "program slug (falls back to config.defaultProgram)")
    .action(async (targetInput: string, opts: DemoStopOptions) => {
      const ctx = getContext();
      const [config, baseUrl] = await Promise.all([ctx.loadConfig(), ctx.getBaseUrl()]);
      const target = parseProjectTarget(
        targetInput,
        opts.program?.trim() || config.defaultProgram,
        baseUrl,
      );

      const store = ctx.openDemoStore();
      try {
        const launcher = new DemoLauncher(store);
        const stopped = await launcher.stopDemo(target.program, target.id);
        if (!stopped) {
          ctx.output.data(
            { ok: false, projectId: target.id, programSlug: target.program, reason: "not tracked" },
            () => `No tracked demo found for ${target.program}/${target.id}.`,
          );
          return;
        }
        ctx.output.data({ ok: true, ...stopped.state }, () => formatDemoRecordsHuman([stopped]));
      } finally {
        store.close();
      }
    });

  demo
    .command("status [id]")
    .description("Show tracked demo status")
    .option("-p, --program <slug>", "program slug filter")
    .action(async (targetInput: string | undefined, opts: DemoStatusOptions) => {
      const ctx = getContext();
      const [config, baseUrl] = await Promise.all([ctx.loadConfig(), ctx.getBaseUrl()]);
      const store = ctx.openDemoStore();
      try {
        if (targetInput) {
          const target = parseProjectTarget(
            targetInput,
            opts.program?.trim() || config.defaultProgram,
            baseUrl,
          );
          const record = store.get(target.program, target.id);
          const list = record ? [record] : [];
          ctx.output.data(
            list.map((r) => ({ ...r.state, backend: r.backend })),
            () => formatDemoRecordsHuman(list),
          );
          return;
        }

        const list = store.list(opts.program?.trim() || undefined);
        ctx.output.data(
          list.map((r) => ({ ...r.state, backend: r.backend })),
          () => formatDemoRecordsHuman(list),
        );
      } finally {
        store.close();
      }
    });
}
