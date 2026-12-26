export type RunnerBackend = "podman" | "docker" | "host" | "bottles";

export interface ExecRequest {
  command: string | readonly string[];
  cwd: string;
  env?: Record<string, string>;
  network?: "none" | "bridge";
  ports?: readonly number[];
  timeoutMs?: number;
  maxOutputBytes?: number;
  signal?: AbortSignal;
  image?: string;
  demoUrl?: string;
  gui?: boolean;
}

export interface ExecResult {
  backend: RunnerBackend;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  truncated: boolean;
}

export interface InteractiveCommand {
  command: string[];
  cwd?: string;
  containerName?: string;
  scratchDir?: string;
  displayCommand: string;
}

export interface DetachedHandle {
  backend: RunnerBackend;
  containerName?: string;
  pid?: number;
  scratchDir?: string;
  commandLine: string;
}

export interface CommandRunner {
  readonly backend: RunnerBackend;
  exec(request: ExecRequest): Promise<ExecResult>;
  buildInteractiveCommand(request: ExecRequest): Promise<InteractiveCommand>;
  stop(handle: Pick<DetachedHandle, "containerName" | "pid" | "scratchDir">): Promise<void>;
}

export class RunnerError extends Error {
  readonly code: string;
  readonly exitCode: number;

  constructor(message: string, code = "RUNNER_ERROR", exitCode = 1, options?: ErrorOptions) {
    super(message, options);
    this.name = "RunnerError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

export function shellQuotePosix(arg: string): string {
  if (/^[A-Za-z0-9_./:=+-]+$/.test(arg)) {
    return arg;
  }
  return `'${arg.replace(/'/g, `'\\''`)}'`;
}

export function commandToShellString(command: string | readonly string[]): string {
  if (typeof command === "string") {
    return command;
  }
  return command.map(shellQuotePosix).join(" ");
}

export function commandToArgv(command: string | readonly string[]): string[] {
  if (typeof command === "string") {
    return ["sh", "-lc", command];
  }
  return [...command];
}
