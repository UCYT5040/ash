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

export class HostCommandRunner implements CommandRunner {
  readonly backend = "host" as const;

  async exec(request: ExecRequest): Promise<ExecResult> {
    const start = performance.now();
    const argv = commandToArgv(request.command);
    const maxBytes = request.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    const timeoutMs = request.timeoutMs ?? DEFAULT_TIMEOUT_MS;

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
        throw new RunnerError("Command aborted before starting.", "ABORTED");
      }
      request.signal.addEventListener("abort", onParent, { once: true });
    }

    try {
      const proc = Bun.spawn(argv, {
        cwd: request.cwd,
        env: { ...process.env, ...request.env },
        stdout: "pipe",
        stderr: "pipe",
      });

      const onAbort = () => {
        try {
          proc.kill();
        } catch {
          // ignore
        }
      };
      controller.signal.addEventListener("abort", onAbort, { once: true });

      try {
        const [stdoutRes, stderrRes, exitCode] = await Promise.all([
          readStreamCapped(proc.stdout as ReadableStream<Uint8Array>, maxBytes),
          readStreamCapped(proc.stderr as ReadableStream<Uint8Array>, maxBytes),
          proc.exited,
        ]);

        if (timedOut) {
          throw new RunnerError(`Host command timed out after ${timeoutMs}ms`, "RUNNER_TIMEOUT");
        }
        if (request.signal?.aborted) {
          throw new RunnerError("Host command aborted.", "ABORTED");
        }

        return {
          backend: "host",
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
    }
  }

  async buildInteractiveCommand(request: ExecRequest): Promise<InteractiveCommand> {
    return {
      command: commandToArgv(request.command),
      cwd: request.cwd,
      displayCommand: commandToShellString(request.command),
    };
  }

  async stop(handle: Pick<DetachedHandle, "containerName" | "pid" | "scratchDir">): Promise<void> {
    if (handle.pid && handle.pid > 0) {
      try {
        process.kill(handle.pid, "SIGTERM");
      } catch {
        // Process may already have exited.
      }
    }
  }
}
