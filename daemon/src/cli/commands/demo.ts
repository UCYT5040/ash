import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { DemoLaunchMode } from "@ash/shared";
import type { Command } from "commander";
import { parseProjectTarget } from "../../ari/adapter";
import {
  resolveRunnerConfig,
  runnerBackendSchema,
  writeConfig,
  type RunnerBackendOption,
} from "../../config/store";
import {
  detectBottlesCli,
  listBottlesDetailed,
  type BottleSummary,
} from "../../runner/bottles";
import type { BrowserScript } from "../../runner/browser-scripts";
import { DemoLauncher } from "../../runner/demo-launcher";
import type { DemoRecord } from "../../runner/demo-store";
import { detectDemoRecipe } from "../../runner/detect-recipe";
import { detectEnvironment } from "../../runner/platform";
import { resolveBottlesRunner, resolveCommandRunner } from "../../runner/resolve";
import { UsageError, type CliContext } from "../context";
import { formatTable } from "../output";

interface DemoStartOptions {
  program?: string;
  sandbox?: string;
  bottle?: string;
  browser?: string;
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

interface DemoScriptsListOptions {
  program?: string;
}

interface DemoScriptsAddOptions {
  program?: string;
  name?: string;
  description?: string;
  matchUrl?: string;
  file?: string;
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
    throw new UsageError(
      `--sandbox must be "auto", "podman", "docker", "bottles", or "host" (got "${raw}").`,
    );
  }
  return parsed.data;
}

function parseBrowserMode(raw: string | undefined): "default" | "chromium" | undefined {
  if (raw === undefined) return undefined;
  if (raw === "default" || raw === "chromium") return raw;
  throw new UsageError(`--browser must be "default" or "chromium" (got "${raw}").`);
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
    .option("--sandbox <backend>", "execution backend: auto, podman, docker, bottles, or host")
    .option("--bottle <name>", "Bottles bottle name (required for --sandbox bottles; recommend a sandboxed Bottle)")
    .option("--browser <mode>", "browser mode: default or chromium (auto-uses chromium if scripts exist)")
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
      const browserOverride = parseBrowserMode(opts.browser);
      const network = parseNetwork(opts.network);
      const effectiveBottle = opts.bottle?.trim() || runnerConfig.bottleName;

      let url = opts.url?.trim();
      let cmd = opts.cmd?.trim();
      let port = parsePort(opts.port);
      let launchMode: DemoLaunchMode;
      let detectedNote: string | undefined;

      if (opts.launchMode) {
        launchMode = parseLaunchMode(opts.launchMode);
      } else if (cmd) {
        launchMode = "terminal";
      } else if (url) {
        launchMode = "browser";
      } else {
        // Prefer ACP-saved demo_recipes over cached AuditBundle.demoRecipe, else detect from Ari project.
        let recipe = null;
        const acpStore = ctx.openAcpStore();
        try {
          recipe = acpStore.getDemoRecipe(target.program, target.id);
        } finally {
          acpStore.close();
        }

        if (!recipe) {
          const auditStore = ctx.openAuditStore();
          try {
            recipe = auditStore.getLatest(target.program, target.id, { includePartial: true })?.bundle.demoRecipe ?? null;
          } finally {
            auditStore.close();
          }
        }

        if (!recipe) {
          const adapter = await ctx.getAriAdapter();
          const project = await adapter.getProject(target.program, target.id);
          recipe = await detectDemoRecipe({ project });
        }

        if (recipe) {
          url = url ?? recipe.url;
          cmd = cmd ?? recipe.startCmd;
          port = port ?? recipe.port;
          launchMode = recipe.launchMode ?? (url ? "browser" : cmd ? "terminal" : "none");
          detectedNote = `Using ${recipe.source} demo recipe (confidence: ${recipe.confidence ?? "medium"}).`;
        } else {
          launchMode = "none";
          detectedNote = "No demo recipe detected; pass --url or --cmd explicitly.";
        }
      }

      let runner;
      if (launchMode === "terminal" || launchMode === "gui") {
        const requestedBackend = backendOverride ?? runnerConfig.backend;
        if (requestedBackend === "bottles") {
          runner = await resolveBottlesRunner({
            backendOverride,
            bottleNameOverride: opts.bottle,
            runnerConfig,
          });
        } else {
          runner = resolveCommandRunner({ backendOverride, runnerConfig });
        }
        if (runner.backend === "host") {
          ctx.output.warn("Running demo directly on the host (no container isolation).");
        }
      }

      let browserScripts: BrowserScript[] = [];
      if (launchMode === "browser") {
        const scriptStore = ctx.openBrowserScriptStore();
        try {
          browserScripts = scriptStore.list(target.program, target.id);
        } finally {
          scriptStore.close();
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
          command: cmd,
          cwd: opts.repo,
          runner,
          image: opts.image,
          network,
          ports: port ? [port] : undefined,
          isCli: Boolean(opts.cli),
          clipboardOnly: Boolean(opts.clipboardOnly),
          needsSudo: Boolean(opts.needsSudo),
          browserMode: browserOverride ?? runnerConfig.browser,
          chromiumPath: runnerConfig.chromiumPath,
          browserScripts,
          bottleName: effectiveBottle,
          env,
        });

        const combinedNote = [detectedNote, result.note].filter(Boolean).join(" ");
        ctx.output.data(
          { ...result.record.state, backend: result.record.backend, note: combinedNote || null },
          () => {
            const lines = [formatDemoRecordsHuman([result.record])];
            if (combinedNote) lines.push(combinedNote);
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

  const scripts = demo
    .command("scripts")
    .description("Inspect or manage ACP-authored controlled-Chromium helper scripts");

  scripts
    .command("list <id>")
    .description("List browser helper scripts attached to a submission")
    .option("-p, --program <slug>", "program slug (falls back to config.defaultProgram)")
    .action(async (targetInput: string, opts: DemoScriptsListOptions) => {
      const ctx = getContext();
      const [config, baseUrl] = await Promise.all([ctx.loadConfig(), ctx.getBaseUrl()]);
      const target = parseProjectTarget(
        targetInput,
        opts.program?.trim() || config.defaultProgram,
        baseUrl,
      );
      const store = ctx.openBrowserScriptStore();
      try {
        const list = store.list(target.program, target.id);
        ctx.output.data(list, (items) => {
          if (items.length === 0) {
            return `No browser scripts attached to ${target.program}/${target.id}.`;
          }
          return formatTable(
            ["ID", "NAME", "MATCH", "DESCRIPTION"],
            items.map((s) => [s.id.slice(0, 8), s.name, s.matchUrl ?? "*", s.description]),
          );
        });
      } finally {
        store.close();
      }
    });

  scripts
    .command("add <id>")
    .description("Attach a browser helper script to a submission from a file")
    .option("-p, --program <slug>", "program slug (falls back to config.defaultProgram)")
    .requiredOption("--name <name>", "short script name")
    .option("--description <text>", "why this script helps review")
    .option("--match-url <pattern>", "URL prefix or wildcard pattern")
    .requiredOption("--file <path>", "path to JS file")
    .action(async (targetInput: string, opts: DemoScriptsAddOptions) => {
      const ctx = getContext();
      const [config, baseUrl] = await Promise.all([ctx.loadConfig(), ctx.getBaseUrl()]);
      const target = parseProjectTarget(
        targetInput,
        opts.program?.trim() || config.defaultProgram,
        baseUrl,
      );
      const code = await readFile(opts.file!, "utf8");
      if (!code.trim()) {
        throw new UsageError("Script file cannot be empty.");
      }
      const script: BrowserScript = {
        id: randomUUID(),
        programSlug: target.program,
        projectId: target.id,
        name: opts.name!.trim(),
        description: opts.description?.trim() ?? "",
        ...(opts.matchUrl?.trim() ? { matchUrl: opts.matchUrl.trim() } : {}),
        code,
        createdAt: new Date().toISOString(),
      };
      const store = ctx.openBrowserScriptStore();
      try {
        store.save(script);
      } finally {
        store.close();
      }
      ctx.output.data(script, (s) => `Saved browser script "${s.name}" (${s.id}) for ${s.programSlug}/${s.projectId}.`);
    });

  scripts
    .command("clear <id>")
    .description("Remove all browser helper scripts attached to a submission")
    .option("-p, --program <slug>", "program slug (falls back to config.defaultProgram)")
    .action(async (targetInput: string, opts: DemoScriptsListOptions) => {
      const ctx = getContext();
      const [config, baseUrl] = await Promise.all([ctx.loadConfig(), ctx.getBaseUrl()]);
      const target = parseProjectTarget(
        targetInput,
        opts.program?.trim() || config.defaultProgram,
        baseUrl,
      );
      const store = ctx.openBrowserScriptStore();
      try {
        const removed = store.clearProject(target.program, target.id);
      ctx.output.data(
        { ok: true, removed, programSlug: target.program, projectId: target.id },
        () => `Removed ${removed} browser script(s) for ${target.program}/${target.id}.`,
      );
    } finally {
      store.close();
    }
  });

  const bottle = demo
    .command("bottle")
    .description("List, select, or clear the configured Bottles bottle (no default is assumed)");

  bottle
    .command("list")
    .description("List available Bottles and show sandbox status")
    .action(async () => {
      const ctx = getContext();
      const [config, cli] = await Promise.all([ctx.loadConfig(), detectBottlesCli()]);
      if (!cli) {
        throw new UsageError(
          "Bottles CLI was not found (checked native bottles-cli and Flatpak com.usebottles.bottles).",
        );
      }
      const bottles = await listBottlesDetailed(cli);
      const configured = config.runner?.bottleName ?? null;
      ctx.output.data(
        { configured, mode: cli.mode, bottles },
        () => {
          if (bottles.length === 0) {
            return "No bottles found. Create a dedicated sandboxed Bottle in Bottles first.";
          }
          return formatTable(
            ["NAME", "SANDBOX", "CONFIGURED"],
            bottles.map((b) => [
              b.name,
              b.sandboxed === true
                ? "sandboxed"
                : b.sandboxed === false
                  ? "unsandboxed"
                  : "unknown",
              b.name === configured ? "yes" : "-",
            ]),
          );
        },
      );
    });

  bottle
    .command("set [name]")
    .description("Configure runner.bottleName in config.json (sandboxed Bottle recommended)")
    .action(async (nameArg: string | undefined) => {
      const ctx = getContext();
      const [config, cli] = await Promise.all([ctx.loadConfig(), detectBottlesCli()]);
      const available: BottleSummary[] = cli ? await listBottlesDetailed(cli) : [];

      let chosen = nameArg?.trim();
      if (!chosen) {
        if (!process.stdin.isTTY) {
          throw new UsageError(
            "Bottle name is required in non-interactive mode: ash demo bottle set <name>",
          );
        }
        if (available.length > 0) {
          ctx.output.info("Available bottles (a dedicated sandboxed Bottle is recommended):");
          available.forEach((b, idx) => {
            const tag =
              b.sandboxed === true
                ? " [sandboxed]"
                : b.sandboxed === false
                  ? " [unsandboxed]"
                  : "";
            ctx.output.info(`  ${idx + 1}. ${b.name}${tag}`);
          });
        } else {
          ctx.output.info("Enter the Bottle name to use (a dedicated sandboxed Bottle is recommended).");
        }
        const raw = await new Promise<string>((resolve, reject) => {
          process.stderr.write("Bottle name (or number): ");
          process.stdin.resume();
          let buf = "";
          const onData = (chunk: Buffer | string) => {
            buf += typeof chunk === "string" ? chunk : chunk.toString("utf8");
            const nl = buf.search(/\r?\n/);
            if (nl !== -1) {
              process.stdin.off("data", onData);
              process.stdin.pause();
              resolve(buf.slice(0, nl).trim());
            }
          };
          const onEnd = () => {
            process.stdin.off("data", onData);
            process.stdin.pause();
            resolve(buf.trim());
          };
          const onErr = (err: Error) => {
            process.stdin.off("data", onData);
            process.stdin.pause();
            reject(err);
          };
          process.stdin.on("data", onData);
          process.stdin.once("end", onEnd);
          process.stdin.once("error", onErr);
        });

        if (/^\d+$/.test(raw)) {
          const idx = Number.parseInt(raw, 10) - 1;
          chosen = available[idx]?.name ?? raw;
        } else {
          chosen = raw;
        }
      }

      if (!chosen) {
        throw new UsageError("Bottle name cannot be empty.");
      }

      const match = available.find((b) => b.name === chosen);
      if (available.length > 0 && !match) {
        throw new UsageError(
          `Bottle "${chosen}" was not found. Available: ${available.map((b) => b.name).join(", ")}.`,
        );
      }

      if (match?.sandboxed === false) {
        ctx.output.warn(
          `Bottle "${chosen}" is NOT sandboxed. We strongly recommend enabling sandboxing or using a dedicated sandboxed Bottle.`,
        );
      }

      const nextConfig = {
        ...config,
        runner: {
          ...config.runner,
          bottleName: chosen,
        },
      };
      await writeConfig(nextConfig, ctx.getConfigPath());

      ctx.output.data(
        {
          ok: true,
          bottleName: chosen,
          sandboxed: match?.sandboxed ?? null,
          configPath: ctx.getConfigPath(),
        },
        (res) => {
          const tag =
            res.sandboxed === true
              ? " [sandboxed]"
              : res.sandboxed === false
                ? " [unsandboxed]"
                : "";
          return `Configured runner.bottleName = "${res.bottleName}"${tag} in ${res.configPath}.`;
        },
      );
    });

  bottle
    .command("clear")
    .description("Remove runner.bottleName from config.json")
    .action(async () => {
      const ctx = getContext();
      const config = await ctx.loadConfig();
      const hadBottle = Boolean(config.runner?.bottleName);
      const nextRunner = { ...config.runner };
      delete nextRunner.bottleName;
      const nextConfig = { ...config };
      if (Object.keys(nextRunner).length > 0) {
        nextConfig.runner = nextRunner;
      } else {
        delete nextConfig.runner;
      }
      await writeConfig(nextConfig, ctx.getConfigPath());

      ctx.output.data(
        { ok: true, cleared: hadBottle, configPath: ctx.getConfigPath() },
        (res) =>
          res.cleared
            ? `Cleared runner.bottleName from ${res.configPath}.`
            : `No runner.bottleName was configured in ${res.configPath}.`,
      );
    });
}
