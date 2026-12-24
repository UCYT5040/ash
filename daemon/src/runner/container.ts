import { randomBytes } from "node:crypto";
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { getCacheDir } from "../config/paths";
import {
  DEFAULT_BINARY_IMAGE,
  DEFAULT_CPU_LIMIT,
  DEFAULT_MEMORY_LIMIT,
  DEFAULT_PIDS_LIMIT,
} from "../config/store";
import {
  commandToArgv,
  commandToShellString,
  RunnerError,
  type CommandRunner,
  type DetachedHandle,
  type ExecRequest,
  type ExecResult,
  type InteractiveCommand,
} from "./types";

const DEFAULT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_BYTES = 256 * 1024;

export function selectContainerImage(options: {
  explicitImage?: string;
  configDefaultImage?: string;
  demoUrl?: string;
}): string {
  if (options.explicitImage?.trim()) {
    return options.explicitImage.trim();
  }
  if (options.configDefaultImage?.trim()) {
    return options.configDefaultImage.trim();
  }
  if (options.demoUrl?.trim()) {
    try {
      const host = new URL(options.demoUrl.trim()).hostname.toLowerCase();
      if (host === "pypi.org" || host.endsWith(".pypi.org")) {
        return "python:3.12-slim";
      }
      if (host === "npmjs.com" || host === "www.npmjs.com") {
        return "node:22-slim";
      }
      if (host === "crates.io" || host.endsWith(".crates.io")) {
        return "rust:1-slim";
      }
      if (host === "pkg.go.dev") {
        return "golang:1.24";
      }
    } catch {
      // Ignore invalid demoUrl and fall back to default binary image.
    }
  }
  return DEFAULT_BINARY_IMAGE;
}

export async function createScratchCopy(
  sourceDir: string,
  scratchRoot: string = path.join(getCacheDir(), "scratch"),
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

export interface BuildContainerRunArgsOptions {
  backend: "podman" | "docker";
  containerName: string;
  scratchDir: string;
  image: string;
  command: string | readonly string[];
  interactive?: boolean;
  network?: "none" | "bridge";
  ports?: readonly number[];
  env?: Record<string, string>;
  memoryLimit?: string;
  cpuLimit?: number;
  pidsLimit?: number;
}

export function buildContainerRunArgs(options: BuildContainerRunArgsOptions): string[] {
  const network =
    options.network ?? (options.ports && options.ports.length > 0 ? "bridge" : "none");

  const args: string[] = [
    "run",
    "--rm",
    "--name",
    options.containerName,
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    `--memory=${options.memoryLimit ?? DEFAULT_MEMORY_LIMIT}`,
    `--cpus=${options.cpuLimit ?? DEFAULT_CPU_LIMIT}`,
    `--pids-limit=${options.pidsLimit ?? DEFAULT_PIDS_LIMIT}`,
    `--network=${network}`,
  ];

  if (options.interactive) {
    args.push("-it");
  }

  if (options.backend === "podman") {
    args.push("--userns=keep-id");
  }

  if (options.ports) {
    for (const port of options.ports) {
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        args.push("-p", `127.0.0.1:${port}:${port}`);
      }
    }
  }

  if (options.env) {
    for (const [key, value] of Object.entries(options.env)) {
      args.push("-e", `${key}=${value}`);
    }
  }

  args.push("-v", `${options.scratchDir}:/workspace:rw,Z`, "-w", "/workspace", options.image);
  args.push(...commandToArgv(options.command));

  return args;
}

async function readStreamCapped(
  stream: ReadableStream<Uint8Array> | null,
  maxBytes: number,
): Promise<{ text: string; truncated: boolean }> {
  if (!stream) {
    return { text: "", truncated: false };
  }
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = Math.max(0, maxBytes - total);
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        truncated = true;
        await reader.cancel().catch(() => {});
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  return { text: Buffer.concat(chunks).toString("utf8"), truncated };
}

export interface ContainerRunnerOptions {
  backend: "podman" | "docker";
  binary?: string;
  defaultImage?: string;
  memoryLimit?: string;
  cpuLimit?: number;
  pidsLimit?: number;
  scratchRoot?: string;
}

export class ContainerCommandRunner implements CommandRunner {
  readonly backend: "podman" | "docker";
  private readonly binary: string;
  private readonly defaultImage?: string;
  private readonly memoryLimit: string;
  private readonly cpuLimit: number;
  private readonly pidsLimit: number;
  private readonly scratchRoot?: string;

  constructor(options: ContainerRunnerOptions) {
    this.backend = options.backend;
    this.binary = options.binary ?? options.backend;
    this.defaultImage = options.defaultImage;
    this.memoryLimit = options.memoryLimit ?? DEFAULT_MEMORY_LIMIT;
    this.cpuLimit = options.cpuLimit ?? DEFAULT_CPU_LIMIT;
    this.pidsLimit = options.pidsLimit ?? DEFAULT_PIDS_LIMIT;
    this.scratchRoot = options.scratchRoot;
  }

  private generateContainerName(): string {
    return `ash-run-${randomBytes(5).toString("hex")}`;
  }

  async exec(request: ExecRequest): Promise<ExecResult> {
    const start = performance.now();
    const scratchDir = await createScratchCopy(request.cwd, this.scratchRoot);
    const containerName = this.generateContainerName();
    const image = selectContainerImage({
      explicitImage: request.image,
      configDefaultImage: this.defaultImage,
      demoUrl: request.demoUrl,
    });
    const maxBytes = request.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;

    const args = buildContainerRunArgs({
      backend: this.backend,
      containerName,
      scratchDir,
      image,
      command: request.command,
      network: request.network,
      ports: request.ports,
      env: request.env,
      memoryLimit: this.memoryLimit,
      cpuLimit: this.cpuLimit,
      pidsLimit: this.pidsLimit,
    });

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const onParent = () => controller.abort();
    if (request.signal) {
      if (request.signal.aborted) {
        clearTimeout(timer);
        await rm(scratchDir, { recursive: true, force: true });
        throw new RunnerError("Command aborted before starting.", "ABORTED");
      }
      request.signal.addEventListener("abort", onParent, { once: true });
    }

    try {
      const proc = Bun.spawn([this.binary, ...args], {
        stdout: "pipe",
        stderr: "pipe",
      });

      const onAbort = () => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
        void this.forceRemoveContainer(containerName);
      };
      controller.signal.addEventListener("abort", onAbort, { once: true });

      try {
        const [stdoutRes, stderrRes, exitCode] = await Promise.all([
          readStreamCapped(proc.stdout as ReadableStream<Uint8Array>, maxBytes),
          readStreamCapped(proc.stderr as ReadableStream<Uint8Array>, maxBytes),
          proc.exited,
        ]);

        if (timedOut) {
          throw new RunnerError(
            `${this.backend} command timed out after ${timeoutMs}ms`,
            "RUNNER_TIMEOUT",
          );
        }
        if (request.signal?.aborted) {
          throw new RunnerError(`${this.backend} command aborted.`, "ABORTED");
        }

        return {
          backend: this.backend,
          exitCode,
          stdout: stdoutRes.text,
          stderr: stderrRes.text,
          durationMs: Math.max(0, Math.round(performance.now() - start)),
          truncated: stdoutRes.truncated || stderrRes.truncated,
        };
      } finally {
        controller.signal.removeEventListener("abort", onAbort);
      }
    } finally {
      clearTimeout(timer);
      if (request.signal) {
        request.signal.removeEventListener("abort", onParent);
      }
      await this.forceRemoveContainer(containerName);
      await rm(scratchDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  async buildInteractiveCommand(request: ExecRequest): Promise<InteractiveCommand> {
    const scratchDir = await createScratchCopy(request.cwd, this.scratchRoot);
    const containerName = this.generateContainerName();
    const image = selectContainerImage({
      explicitImage: request.image,
      configDefaultImage: this.defaultImage,
      demoUrl: request.demoUrl,
    });
    const args = buildContainerRunArgs({
      backend: this.backend,
      containerName,
      scratchDir,
      image,
      command: request.command,
      interactive: true,
      network: request.network,
      ports: request.ports,
      env: request.env,
      memoryLimit: this.memoryLimit,
      cpuLimit: this.cpuLimit,
      pidsLimit: this.pidsLimit,
    });

    return {
      command: [this.binary, ...args],
      containerName,
      scratchDir,
      displayCommand: `${this.backend} run (${image}) ${commandToShellString(request.command)}`,
    };
  }

  private async forceRemoveContainer(name: string): Promise<void> {
    try {
      const proc = Bun.spawn([this.binary, "rm", "-f", name], {
        stdout: "ignore",
        stderr: "ignore",
      });
      await proc.exited;
    } catch {
      // Container may already be stopped/removed.
    }
  }

  async stop(handle: Pick<DetachedHandle, "containerName" | "pid" | "scratchDir">): Promise<void> {
    if (handle.containerName) {
      await this.forceRemoveContainer(handle.containerName);
    }
    if (handle.pid && handle.pid > 0) {
      try {
        process.kill(handle.pid, "SIGTERM");
      } catch {
        // Process may already have exited.
      }
    }
    if (handle.scratchDir) {
      await rm(handle.scratchDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
