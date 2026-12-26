import { rm } from "node:fs/promises";
import type { DemoLaunchMode, DemoState } from "@ash/shared";
import { buildBottlesStopArgs, detectBottlesCli } from "./bottles";
import type { BrowserScript } from "./browser-scripts";
import { launchControlledChromium, stopControlledChromium } from "./chromium";
import type { DemoRecord, DemoStore } from "./demo-store";
import {
  buildTerminalSpawnArgs,
  copyToClipboard,
  detectEnvironment,
  openUrlInBrowser,
  validateHttpUrl,
  type PlatformEnvironment,
} from "./platform";
import { RunnerError, type CommandRunner } from "./types";

export interface CliLaunchResolution {
  mode: "command" | "clipboard";
  command: string | null;
  clipboardText?: string;
  reason: string;
}

export type CliFlagProbe = (command: string) => Promise<boolean>;

export async function resolveCliLaunchCommand(
  binaryOrCommand: string,
  options: {
    clipboardOnly?: boolean;
    needsSudo?: boolean;
    probe?: CliFlagProbe;
  } = {},
): Promise<CliLaunchResolution> {
  const trimmed = binaryOrCommand.trim();
  if (!trimmed) {
    throw new RunnerError("CLI command cannot be empty.", "INVALID_COMMAND", 2);
  }

  if (options.clipboardOnly || options.needsSudo) {
    return {
      mode: "clipboard",
      command: null,
      clipboardText: trimmed,
      reason: options.needsSudo
        ? "Command requires elevated privileges; copied to clipboard for manual execution."
        : "Copied command to clipboard and opening an empty terminal.",
    };
  }

  if (options.probe) {
    const helpCmd = `${trimmed} --help`;
    if (await options.probe(helpCmd)) {
      return {
        mode: "command",
        command: helpCmd,
        reason: "Using --help flag.",
      };
    }
    const versionCmd = `${trimmed} --version`;
    if (await options.probe(versionCmd)) {
      return {
        mode: "command",
        command: versionCmd,
        reason: "--help unavailable; falling back to --version.",
      };
    }
  }

  return {
    mode: "command",
    command: trimmed,
    reason: options.probe
      ? "Neither --help nor --version succeeded; running main command."
      : "Running CLI command directly.",
  };
}

export interface StartDemoOptions {
  programSlug: string;
  projectId: string;
  launchMode: DemoLaunchMode;
  url?: string;
  command?: string;
  installCmd?: string;
  buildCmd?: string;
  cwd?: string;
  runner?: CommandRunner;
  image?: string;
  network?: "none" | "bridge";
  ports?: readonly number[];
  isCli?: boolean;
  clipboardOnly?: boolean;
  needsSudo?: boolean;
  browserMode?: "default" | "chromium";
  chromiumPath?: string;
  browserScripts?: readonly BrowserScript[];
  bottleName?: string;
  title?: string;
  env?: PlatformEnvironment;
}

export interface StartDemoResult {
  record: DemoRecord;
  note?: string;
}

export interface DemoLauncherOptions {
  onProcessExit?: (event: {
    programSlug: string;
    projectId: string;
    pid: number | null;
    exitCode: number;
    stdoutTail: string;
    stderrTail: string;
  }) => void;
}

export class DemoLauncher {
  private readonly store: DemoStore;
  private readonly onProcessExit?: DemoLauncherOptions["onProcessExit"];

  constructor(store: DemoStore, options: DemoLauncherOptions = {}) {
    this.store = store;
    this.onProcessExit = options.onProcessExit;
  }

  async startDemo(options: StartDemoOptions): Promise<StartDemoResult> {
    const env = options.env ?? detectEnvironment();
    const now = new Date().toISOString();

    if (options.launchMode === "browser") {
      if (!options.url) {
        throw new RunnerError(
          "A URL is required when launchMode is \"browser\".",
          "MISSING_URL",
          2,
        );
      }
      const url = validateHttpUrl(options.url);
      const scripts = options.browserScripts ?? [];
      const useChromium = options.browserMode === "chromium" || scripts.length > 0;

      if (useChromium) {
        const handle = await launchControlledChromium({
          url,
          binary: options.chromiumPath,
          scripts,
        });
        const state: DemoState = {
          projectId: options.projectId,
          programSlug: options.programSlug,
          status: "running",
          launchMode: "browser",
          url,
          startedAt: now,
        };
        const record: DemoRecord = {
          programSlug: options.programSlug,
          projectId: options.projectId,
          backend: null,
          containerName: null,
          pid: handle.pid,
          scratchDir: null,
          profileDir: handle.profileDir,
          cdpPort: handle.cdpPort,
          commandLine: url,
          state,
        };
        this.store.upsert(record);
        const scriptNote =
          handle.injectedScripts.length > 0
            ? ` (injected ${handle.injectedScripts.length} script(s): ${handle.injectedScripts.join(", ")})`
            : "";
        return {
          record,
          note: `Opened ${url} in controlled Chromium (CDP port ${handle.cdpPort})${scriptNote}.`,
        };
      }

      await openUrlInBrowser(url, env);
      const state: DemoState = {
        projectId: options.projectId,
        programSlug: options.programSlug,
        status: "running",
        launchMode: "browser",
        url,
        startedAt: now,
      };
      const record: DemoRecord = {
        programSlug: options.programSlug,
        projectId: options.projectId,
        backend: null,
        containerName: null,
        pid: null,
        scratchDir: null,
        commandLine: url,
        state,
      };
      this.store.upsert(record);
      return { record, note: `Opened ${url} in browser.` };
    }

    if (options.launchMode === "none") {
      const state: DemoState = {
        projectId: options.projectId,
        programSlug: options.programSlug,
        status: "stopped",
        launchMode: "none",
        ...(options.url ? { url: validateHttpUrl(options.url) } : {}),
        stoppedAt: now,
      };
      const record: DemoRecord = {
        programSlug: options.programSlug,
        projectId: options.projectId,
        backend: null,
        containerName: null,
        pid: null,
        scratchDir: null,
        commandLine: null,
        state,
      };
      this.store.upsert(record);
      return { record, note: "No runnable demo configured (launchMode=none)." };
    }

    if (!options.runner) {
      throw new RunnerError(
        `A CommandRunner is required to launch a ${options.launchMode} demo.`,
        "MISSING_RUNNER",
      );
    }
    if (!options.command || !options.command.trim()) {
      throw new RunnerError(
        `A command is required when launchMode is "${options.launchMode}".`,
        "MISSING_COMMAND",
        2,
      );
    }
    if (!options.cwd) {
      throw new RunnerError(
        `A working directory (repo path) is required when launchMode is "${options.launchMode}".`,
        "MISSING_CWD",
        2,
      );
    }

    const runner = options.runner;
    let effectiveCommand: string | null = options.command.trim();
    let note: string | undefined;

    const chainSetupCommands = (mainCmd: string): string => {
      const steps: string[] = [];
      for (const setup of [options.installCmd, options.buildCmd]) {
        const trimmed = setup?.trim();
        if (trimmed && !mainCmd.includes(trimmed)) {
          steps.push(trimmed);
        }
      }
      steps.push(mainCmd);
      return steps.join(" && ");
    };

    if (options.launchMode === "terminal" && options.isCli) {
      const probe: CliFlagProbe | undefined =
        options.clipboardOnly || options.needsSudo
          ? undefined
          : async (cmd) => {
              const res = await runner.exec({
                command: cmd,
                cwd: options.cwd!,
                image: options.image,
                demoUrl: options.url,
                network: options.network,
                timeoutMs: 15_000,
              });
              return res.exitCode === 0;
            };

      const resolution = await resolveCliLaunchCommand(effectiveCommand, {
        clipboardOnly: options.clipboardOnly,
        needsSudo: options.needsSudo,
        probe,
      });

      if (resolution.mode === "clipboard") {
        const copied = resolution.clipboardText
          ? await copyToClipboard(resolution.clipboardText, env)
          : false;
        effectiveCommand = null;
        note = copied
          ? `${resolution.reason} (Copied: ${resolution.clipboardText})`
          : `${resolution.reason} (Clipboard tool unavailable; run: ${resolution.clipboardText})`;
      } else {
        effectiveCommand = resolution.command;
        note = resolution.reason;
      }
    }

    if (options.launchMode === "terminal") {
      if (!env.terminal) {
        throw new RunnerError(
          "No supported terminal emulator found. Set TERMINAL or configure runner.terminal in config.json.",
          "NO_TERMINAL",
        );
      }

      if (effectiveCommand === null) {
        const termArgs = buildTerminalSpawnArgs(env.terminal, null, {
          title: options.title ?? `ASH Demo: ${options.projectId}`,
          keepOpen: true,
        });
        const proc = Bun.spawn(termArgs, {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
        });
        proc.unref();

        const state: DemoState = {
          projectId: options.projectId,
          programSlug: options.programSlug,
          status: "running",
          launchMode: "terminal",
          startedAt: now,
        };
        const record: DemoRecord = {
          programSlug: options.programSlug,
          projectId: options.projectId,
          backend: runner.backend,
          containerName: null,
          pid: proc.pid ?? null,
          scratchDir: null,
          commandLine: options.command.trim(),
          state,
        };
        this.store.upsert(record);
        return { record, note };
      }

      const finalCommand = chainSetupCommands(effectiveCommand);
      const interactive = await runner.buildInteractiveCommand({
        command: finalCommand,
        cwd: options.cwd,
        image: options.image,
        demoUrl: options.url,
        network: options.network,
        ports: options.ports,
      });

      const termArgs = buildTerminalSpawnArgs(env.terminal, interactive.command, {
        title: options.title ?? `ASH Demo: ${options.projectId}`,
        cwd: interactive.cwd,
        keepOpen: true,
      });
      const proc = Bun.spawn(termArgs, {
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
      });
      proc.unref();

      const state: DemoState = {
        projectId: options.projectId,
        programSlug: options.programSlug,
        status: "running",
        launchMode: "terminal",
        ...(options.ports && options.ports[0]
          ? { url: `http://127.0.0.1:${options.ports[0]}` }
          : {}),
        startedAt: now,
      };
      const record: DemoRecord = {
        programSlug: options.programSlug,
        projectId: options.projectId,
        backend: runner.backend,
        containerName: interactive.containerName ?? null,
        pid: proc.pid ?? null,
        scratchDir: interactive.scratchDir ?? null,
        commandLine: interactive.displayCommand,
        state,
      };
      this.store.upsert(record);
      return { record, note };
    }

    // GUI launch
    const interactive = await runner.buildInteractiveCommand({
      command: chainSetupCommands(effectiveCommand!),
      cwd: options.cwd,
      image: options.image,
      demoUrl: options.url,
      gui: true,
      network: options.network,
      ports: options.ports,
    });
    const proc = Bun.spawn(interactive.command, {
      cwd: interactive.cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });

    const state: DemoState = {
      projectId: options.projectId,
      programSlug: options.programSlug,
      status: "running",
      launchMode: "gui",
      startedAt: now,
    };
    const record: DemoRecord = {
      programSlug: options.programSlug,
      projectId: options.projectId,
      backend: runner.backend,
      containerName: interactive.containerName ?? null,
      pid: proc.pid ?? null,
      scratchDir: interactive.scratchDir ?? null,
      bottleName: runner.backend === "bottles" ? (options.bottleName ?? null) : null,
      commandLine: interactive.displayCommand,
      state,
    };
    this.store.upsert(record);

    if (this.onProcessExit) {
      const readTail = async (stream: ReadableStream<Uint8Array> | null): Promise<string> => {
        if (!stream) return "";
        const reader = stream.getReader();
        const decoder = new TextDecoder();
        let buf = "";
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (!value) continue;
            buf += decoder.decode(value, { stream: true });
            if (buf.length > 4096) buf = buf.slice(-4096);
          }
          buf += decoder.decode();
        } catch {
          // ignore read error on exit
        }
        return buf.trim().slice(-1500);
      };
      const stdoutPromise = readTail(proc.stdout as ReadableStream<Uint8Array> | null);
      const stderrPromise = readTail(proc.stderr as ReadableStream<Uint8Array> | null);
      const onExit = this.onProcessExit;
      void proc.exited
        .then(async (exitCode) => {
          const [stdoutTail, stderrTail] = await Promise.all([stdoutPromise, stderrPromise]);
          onExit({
            programSlug: options.programSlug,
            projectId: options.projectId,
            pid: record.pid,
            exitCode,
            stdoutTail,
            stderrTail,
          });
        })
        .catch(() => {
          // ignore watcher errors
        });
    } else {
      proc.unref();
    }

    return { record, note: `Launched GUI demo (${runner.backend}).` };
  }

  async stopDemo(
    programSlug: string,
    projectId: string,
    runner?: CommandRunner,
  ): Promise<DemoRecord | null> {
    const existing = this.store.get(programSlug, projectId);
    if (!existing) {
      return null;
    }

    if (existing.profileDir) {
      await stopControlledChromium({
        pid: existing.pid,
        profileDir: existing.profileDir,
      });
    } else if (runner) {
      await runner.stop({
        containerName: existing.containerName ?? undefined,
        pid: existing.pid ?? undefined,
        scratchDir: existing.scratchDir ?? undefined,
      });
    } else {
      if (existing.containerName && (existing.backend === "podman" || existing.backend === "docker")) {
        const proc = Bun.spawn([existing.backend, "rm", "-f", existing.containerName], {
          stdout: "ignore",
          stderr: "ignore",
        });
        await proc.exited.catch(() => {});
      }
      if (existing.backend === "bottles" && existing.bottleName) {
        const cli = await detectBottlesCli();
        if (cli) {
          const proc = Bun.spawn([...cli.prefix, ...buildBottlesStopArgs(existing.bottleName)], {
            stdout: "ignore",
            stderr: "ignore",
          });
          await proc.exited.catch(() => {});
        }
      }
      if (existing.pid && existing.pid > 0) {
        try {
          process.kill(existing.pid, "SIGTERM");
        } catch {
          // already exited
        }
      }
      if (existing.scratchDir) {
        await rm(existing.scratchDir, { recursive: true, force: true }).catch(() => {});
      }
    }

    const updated: DemoRecord = {
      ...existing,
      containerName: null,
      pid: null,
      scratchDir: null,
      profileDir: null,
      cdpPort: null,
      state: {
        ...existing.state,
        status: "stopped",
        stoppedAt: new Date().toISOString(),
      },
    };
    this.store.upsert(updated);
    return updated;
  }
}
