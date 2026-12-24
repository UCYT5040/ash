import type { ResolvedRunnerConfig, RunnerBackendOption } from "../config/store";
import { BottlesCommandRunner, detectBottlesCli, type BottlesCliInfo } from "./bottles";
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
  bottleNameOverride?: string;
  runnerConfig?: Partial<ResolvedRunnerConfig>;
  which?: (cmd: string) => string | null;
  scratchRoot?: string;
  bottlesCli?: BottlesCliInfo | null;
}

export async function resolveBottlesRunner(
  options: ResolveRunnerOptions = {},
): Promise<BottlesCommandRunner> {
  if (process.platform !== "linux") {
    throw new RunnerError(
      "The Bottles backend is only supported on Linux.",
      "BOTTLES_UNSUPPORTED_PLATFORM",
    );
  }
  const bottleName = options.bottleNameOverride?.trim() || options.runnerConfig?.bottleName?.trim();
  if (!bottleName) {
    throw new RunnerError(
      "No Bottle name specified. Pass --bottle <name> or set runner.bottleName in config.json. We strongly recommend using a dedicated sandboxed Bottle.",
      "MISSING_BOTTLE",
      2,
    );
  }
  const cli = options.bottlesCli !== undefined ? options.bottlesCli : await detectBottlesCli();
  if (!cli) {
    throw new RunnerError(
      "Bottles CLI was not found (checked native bottles-cli and Flatpak com.usebottles.bottles).",
      "RUNTIME_UNAVAILABLE",
    );
  }
  return new BottlesCommandRunner({ cli, bottleName });
}

export function resolveCommandRunner(options: ResolveRunnerOptions = {}): CommandRunner {
  const which = options.which ?? ((cmd: string) => Bun.which(cmd));
  const requested: RunnerBackendOption =
    options.backendOverride ?? options.runnerConfig?.backend ?? "auto";

  if (requested === "bottles") {
    throw new RunnerError(
      "Use resolveBottlesRunner() for the async \"bottles\" backend.",
      "RUNTIME_UNAVAILABLE",
    );
  }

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
