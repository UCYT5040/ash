import { randomBytes } from "node:crypto";
import { cp, mkdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getCacheDir } from "../config/paths";
import {
  commandToShellString,
  RunnerError,
  type CommandRunner,
  type DetachedHandle,
  type ExecRequest,
  type ExecResult,
  type InteractiveCommand,
} from "./types";

export const FLATPAK_BOTTLES_APP_ID = "com.usebottles.bottles";

export interface BottlesCliInfo {
  mode: "native" | "flatpak";
  prefix: string[];
}

export interface DetectBottlesOptions {
  platform?: NodeJS.Platform;
  which?: (cmd: string) => string | null;
  hasFlatpakBottles?: () => Promise<boolean>;
}

async function defaultHasFlatpakBottles(): Promise<boolean> {
  if (!Bun.which("flatpak")) return false;
  try {
    const proc = Bun.spawn(["flatpak", "info", FLATPAK_BOTTLES_APP_ID], {
      stdout: "ignore",
      stderr: "ignore",
    });
    return (await proc.exited) === 0;
  } catch {
    return false;
  }
}

export async function detectBottlesCli(
  options: DetectBottlesOptions = {},
): Promise<BottlesCliInfo | null> {
  const platform = options.platform ?? process.platform;
  if (platform !== "linux") {
    return null;
  }

  const which = options.which ?? ((cmd: string) => Bun.which(cmd));
  if (which("bottles-cli") !== null) {
    return {
      mode: "native",
      prefix: ["bottles-cli"],
    };
  }

  const hasFlatpak = options.hasFlatpakBottles ?? defaultHasFlatpakBottles;
  if (await hasFlatpak()) {
    return {
      mode: "flatpak",
      prefix: ["flatpak", "run", "--command=bottles-cli", FLATPAK_BOTTLES_APP_ID],
    };
  }

  return null;
}

export interface BottleSummary {
  name: string;
  sandboxed?: boolean;
}

export function parseBottlesDetailsOutput(output: string): BottleSummary[] {
  const trimmed = output.trim();
  if (!trimmed) return [];

  // `bottles-cli -j list bottles` returns a JSON object keyed by bottle name after log lines.
  const objStart = trimmed.search(/^\s*\{/m);
  if (objStart !== -1) {
    try {
      const parsed = JSON.parse(trimmed.slice(objStart)) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const entries: BottleSummary[] = [];
        for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
          if (val && typeof val === "object") {
            const rec = val as { Name?: unknown; name?: unknown; Parameters?: { sandbox?: unknown } };
            const name =
              typeof rec.Name === "string"
                ? rec.Name.trim()
                : typeof rec.name === "string"
                  ? rec.name.trim()
                  : key.trim();
            if (!name) continue;
            const sandboxed =
              typeof rec.Parameters?.sandbox === "boolean" ? rec.Parameters.sandbox : undefined;
            entries.push({ name, ...(sandboxed !== undefined ? { sandboxed } : {}) });
          } else if (key.trim()) {
            entries.push({ name: key.trim() });
          }
        }
        return entries;
      }
    } catch {
      // Fall through to array / plain-text parsing.
    }
  }

  const arrStart = trimmed.indexOf("[");
  if (arrStart !== -1) {
    try {
      const parsed = JSON.parse(trimmed.slice(arrStart)) as unknown;
      if (Array.isArray(parsed)) {
        return parsed
          .map((item): BottleSummary | null => {
            if (typeof item === "string" && item.trim()) return { name: item.trim() };
            if (item && typeof item === "object") {
              const rec = item as { Name?: unknown; name?: unknown; Parameters?: { sandbox?: unknown } };
              const name =
                typeof rec.Name === "string"
                  ? rec.Name.trim()
                  : typeof rec.name === "string"
                    ? rec.name.trim()
                    : "";
              if (!name) return null;
              const sandboxed =
                typeof rec.Parameters?.sandbox === "boolean" ? rec.Parameters.sandbox : undefined;
              return { name, ...(sandboxed !== undefined ? { sandboxed } : {}) };
            }
            return null;
          })
          .filter((entry): entry is BottleSummary => entry !== null);
      }
    } catch {
      // Fall back to plain-text bullet parsing below.
    }
  }

  const entries: BottleSummary[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    const match = line.match(/^\s*-\s+(.+?)\s*$/);
    if (match && match[1]) {
      entries.push({ name: match[1] });
    }
  }
  return entries;
}

export function parseBottlesListOutput(output: string): string[] {
  return parseBottlesDetailsOutput(output).map((b) => b.name);
}

export async function listBottlesDetailed(cli: BottlesCliInfo): Promise<BottleSummary[]> {
  try {
    const proc = Bun.spawn([...cli.prefix, "-j", "list", "bottles"], {
      stdout: "pipe",
      stderr: "pipe",
    });
    const [stdout, exitCode] = await Promise.all([
      new Response(proc.stdout as ReadableStream<Uint8Array>).text(),
      proc.exited,
    ]);
    if (exitCode !== 0) {
      return [];
    }
    return parseBottlesDetailsOutput(stdout);
  } catch {
    return [];
  }
}

export async function listBottles(cli: BottlesCliInfo): Promise<string[]> {
  return (await listBottlesDetailed(cli)).map((b) => b.name);
}

export function buildBottlesRunArgs(options: {
  bottleName: string;
  executable: string;
  args?: readonly string[];
}): string[] {
  return [
    "run",
    "-b",
    options.bottleName,
    "-e",
    options.executable,
    ...(options.args ?? []),
  ];
}

export function buildBottlesStopArgs(bottleName: string): string[] {
  return ["stop", "-b", bottleName];
}

function splitCommandForBottles(command: string | readonly string[]): {
  executable: string;
  args: string[];
} {
  if (Array.isArray(command)) {
    const [executable, ...args] = command;
    if (!executable) {
      throw new RunnerError("Bottles executable cannot be empty.", "INVALID_COMMAND", 2);
    }
    return { executable, args };
  }
  const parts = String(command).trim().split(/\s+/).filter(Boolean);
  const [executable, ...args] = parts;
  if (!executable) {
    throw new RunnerError("Bottles executable cannot be empty.", "INVALID_COMMAND", 2);
  }
  return { executable, args };
}

async function resolveBottlesScratchRoot(
  cli: BottlesCliInfo,
  bottleName: string,
  homeDir: string = os.homedir(),
): Promise<string> {
  if (cli.mode === "flatpak") {
    const bottleDriveC = path.join(
      homeDir,
      ".var",
      "app",
      FLATPAK_BOTTLES_APP_ID,
      "data",
      "bottles",
      "bottles",
      bottleName,
      "drive_c",
    );
    const exists = await stat(bottleDriveC)
      .then((info) => info.isDirectory())
      .catch(() => false);
    if (exists) {
      return path.join(bottleDriveC, "ash-scratch");
    }
  }
  return path.join(getCacheDir(), "bottles-scratch");
}

async function stageBottlesScratch(
  sourceDir: string,
  scratchRoot: string,
): Promise<string> {
  const resolvedSource = path.resolve(sourceDir);
  await mkdir(scratchRoot, { recursive: true });
  const dest = path.join(scratchRoot, `run-${randomBytes(6).toString("hex")}`);
  await cp(resolvedSource, dest, {
    recursive: true,
    filter: (src) => path.basename(src) !== ".git",
  });
  return dest;
}

export interface BottlesRunnerOptions {
  cli: BottlesCliInfo;
  bottleName: string;
}

export class BottlesCommandRunner implements CommandRunner {
  readonly backend = "bottles" as const;
  private readonly cli: BottlesCliInfo;
  private readonly bottleName: string;

  constructor(options: BottlesRunnerOptions) {
    if (!options.bottleName.trim()) {
      throw new RunnerError(
        "A Bottle name is required. Pass --bottle <name> or set runner.bottleName in config.json. We strongly recommend using a dedicated sandboxed Bottle.",
        "MISSING_BOTTLE",
        2,
      );
    }
    this.cli = options.cli;
    this.bottleName = options.bottleName.trim();
  }

  private async prepareExecutable(request: ExecRequest): Promise<{
    scratchDir: string;
    executable: string;
    args: string[];
  }> {
    const scratchRoot = await resolveBottlesScratchRoot(this.cli, this.bottleName);
    const scratchDir = await stageBottlesScratch(request.cwd, scratchRoot);
    const { executable, args } = splitCommandForBottles(request.command);
    const resolvedExe = path.isAbsolute(executable)
      ? executable
      : path.join(scratchDir, executable);
    return { scratchDir, executable: resolvedExe, args };
  }

  async exec(request: ExecRequest): Promise<ExecResult> {
    const start = performance.now();
    const { scratchDir, executable, args } = await this.prepareExecutable(request);
    const runArgs = buildBottlesRunArgs({
      bottleName: this.bottleName,
      executable,
      args,
    });

    try {
      const proc = Bun.spawn([...this.cli.prefix, ...runArgs], {
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout as ReadableStream<Uint8Array>).text(),
        new Response(proc.stderr as ReadableStream<Uint8Array>).text(),
        proc.exited,
      ]);
      return {
        backend: "bottles",
        exitCode,
        stdout,
        stderr,
        durationMs: Math.max(0, Math.round(performance.now() - start)),
        truncated: false,
      };
    } finally {
      await rm(scratchDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async buildInteractiveCommand(request: ExecRequest): Promise<InteractiveCommand> {
    const { scratchDir, executable, args } = await this.prepareExecutable(request);
    const runArgs = buildBottlesRunArgs({
      bottleName: this.bottleName,
      executable,
      args,
    });

    return {
      command: [...this.cli.prefix, ...runArgs],
      scratchDir,
      displayCommand: `bottles-cli run -b ${this.bottleName} ${commandToShellString(request.command)}`,
    };
  }

  async stop(handle: Pick<DetachedHandle, "containerName" | "pid" | "scratchDir">): Promise<void> {
    try {
      const proc = Bun.spawn([...this.cli.prefix, ...buildBottlesStopArgs(this.bottleName)], {
        stdout: "ignore",
        stderr: "ignore",
      });
      await proc.exited;
    } catch {
      // ignore
    }
    if (handle.pid && handle.pid > 0) {
      try {
        process.kill(handle.pid, "SIGTERM");
      } catch {
        // already exited
      }
    }
    if (handle.scratchDir) {
      await rm(handle.scratchDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
