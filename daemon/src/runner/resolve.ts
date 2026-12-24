import type { ResolvedRunnerConfig, RunnerBackendOption } from "../config/store";
import { ContainerCommandRunner } from "./container";
import { HostCommandRunner } from "./host";
import { RunnerError, type CommandRunner } from "./types";

export interface DetectedContainerRuntime {
  backend: "podman" | "docker";
  version: string;
}

export interface DetectRuntimeOptions {
  which?: (cmd: string) => string | null;
  readVersion?: (cmd: string) => Promise<string | null>;
}

async function defaultReadVersion(cmd: string): Promise<string | null> {
  try {
    const proc = Bun.spawn([cmd, "--version"], { stdout: "pipe", stderr: "pipe" });
    const [stdout, exitCode] = await Promise.all([
      new Response(proc.stdout as ReadableStream<Uint8Array>).text(),
      proc.exited,
    ]);
    if (exitCode !== 0) return null;
    return stdout.trim().split(/\r?\n/)[0]?.trim() || null;
  } catch {
    return null;
  }
}

export async function detectContainerRuntime(
  options: DetectRuntimeOptions = {},
): Promise<DetectedContainerRuntime | null> {
  const which = options.which ?? ((cmd: string) => Bun.which(cmd));
  const readVersion = options.readVersion ?? defaultReadVersion;

  for (const backend of ["podman", "docker"] as const) {
    if (which(backend) !== null) {
      const version = (await readVersion(backend)) ?? `${backend} (version unknown)`;
      return { backend, version };
    }
  }
  return null;
}

export interface ResolveRunnerOptions {
  backendOverride?: RunnerBackendOption;
  runnerConfig?: Partial<ResolvedRunnerConfig>;
  which?: (cmd: string) => string | null;
  scratchRoot?: string;
}

export function resolveCommandRunner(options: ResolveRunnerOptions = {}): CommandRunner {
  const which = options.which ?? ((cmd: string) => Bun.which(cmd));
  const requested: RunnerBackendOption =
    options.backendOverride ?? options.runnerConfig?.backend ?? "auto";

  if (requested === "host") {
    return new HostCommandRunner();
  }

  if (requested === "podman" || requested === "docker") {
    if (which(requested) === null) {
      throw new RunnerError(
        `Container runtime "${requested}" was not found in PATH. Install ${requested} or opt in with --sandbox host.`,
        "RUNTIME_UNAVAILABLE",
      );
    }
    return new ContainerCommandRunner({
      backend: requested,
      defaultImage: options.runnerConfig?.defaultImage,
      memoryLimit: options.runnerConfig?.memoryLimit,
      cpuLimit: options.runnerConfig?.cpuLimit,
      pidsLimit: options.runnerConfig?.pidsLimit,
      scratchRoot: options.scratchRoot,
    });
  }

  // Auto-detect order: podman -> docker. Never silently fall back to host.
  for (const backend of ["podman", "docker"] as const) {
    if (which(backend) !== null) {
      return new ContainerCommandRunner({
        backend,
        defaultImage: options.runnerConfig?.defaultImage,
        memoryLimit: options.runnerConfig?.memoryLimit,
        cpuLimit: options.runnerConfig?.cpuLimit,
        pidsLimit: options.runnerConfig?.pidsLimit,
        scratchRoot: options.scratchRoot,
      });
    }
  }

  throw new RunnerError(
    "No container runtime (podman or docker) found in PATH. Install Podman/Docker for isolated execution, or explicitly opt into --sandbox host.",
    "RUNTIME_UNAVAILABLE",
  );
}
