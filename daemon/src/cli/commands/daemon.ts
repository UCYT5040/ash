import type { Command } from "commander";
import { ensureDaemonToken } from "../../config/credentials";
import { DEFAULT_DAEMON_PORT } from "../../config/store";
import { createDaemonServer } from "../../server/http";
import { applyPairingPayload, decodePairingPayload } from "../../server/pairing";
import { UsageError, type CliContext } from "../context";

interface DaemonStartOptions {
  port?: string;
  pair?: string;
  showToken?: boolean;
  rotateToken?: boolean;
  background?: boolean;
}

interface DaemonTokenOptions {
  rotate?: boolean;
}

function parsePort(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/.test(raw)) {
    throw new UsageError(`--port must be an integer between 0 and 65535 (got "${raw}").`);
  }
  const value = Number.parseInt(raw, 10);
  if (value < 0 || value > 65535) {
    throw new UsageError(`--port must be between 0 and 65535 (got "${raw}").`);
  }
  return value;
}

async function runDaemonStart(
  ctx: CliContext,
  opts: DaemonStartOptions,
  version: string,
): Promise<void> {
  const port = parsePort(opts.port);

  let activeToken: string;
  if (opts.pair) {
    const payload = decodePairingPayload(opts.pair);
    const applied = await applyPairingPayload(payload, {
      configPath: ctx.getConfigPath(),
    });
    for (const w of applied.warnings) ctx.output.warn(w);
    ctx.output.info(
      `Paired daemon "${applied.daemonId}" (allowed origins: ${applied.allowedOrigins.join(", ") || "localhost only"}).`,
    );
    activeToken = payload.daemonToken;
  } else {
    const ensured = await ensureDaemonToken({ rotate: Boolean(opts.rotateToken) });
    if (ensured.warning) ctx.output.warn(ensured.warning);
    activeToken = ensured.token;
    if (ensured.created || opts.showToken) {
      ctx.output.info(`Daemon token (${ensured.source}): ${activeToken}`);
    }
  }

  const handle = await createDaemonServer({
    configPath: ctx.getConfigPath(),
    token: activeToken,
    version,
    port,
    enableBackground: opts.background !== false,
  });

  ctx.output.info(
    `ASH daemon listening on ${handle.url} (default port: ${DEFAULT_DAEMON_PORT}). Press Ctrl+C to stop.`,
  );

  await new Promise<void>((resolve) => {
    const shutdown = () => {
      ctx.output.info("Shutting down ASH daemon...");
      void handle.stop().finally(resolve);
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
}

export function registerDaemonCommands(
  program: Command,
  getContext: () => CliContext,
  version = "0.1.0",
): void {
  const daemon = program
    .command("daemon")
    .description("Run the local ASH daemon HTTP/SSE server and coordinator bridge")
    .option("--port <port>", `loopback port to bind (default: ${DEFAULT_DAEMON_PORT})`)
    .option("--pair <payload>", "apply a base64url pairing payload from the web UI before starting")
    .option("--show-token", "print the local daemon bearer token on startup")
    .option("--rotate-token", "generate and save a new local daemon bearer token before starting")
    .option("--no-background", "disable background triage polling for this run")
    .action(async (opts: DaemonStartOptions) => {
      await runDaemonStart(getContext(), opts, version);
    });

  daemon
    .command("start")
    .description("Start the local ASH daemon server")
    .option("--port <port>", `loopback port to bind (default: ${DEFAULT_DAEMON_PORT})`)
    .option("--pair <payload>", "apply a base64url pairing payload from the web UI before starting")
    .option("--show-token", "print the local daemon bearer token on startup")
    .option("--rotate-token", "generate and save a new local daemon bearer token before starting")
    .option("--no-background", "disable background triage polling for this run")
    .action(async (opts: DaemonStartOptions) => {
      await runDaemonStart(getContext(), opts, version);
    });

  daemon
    .command("token")
    .description("Print or rotate the local daemon bearer token")
    .option("--rotate", "generate and save a new daemon bearer token")
    .action(async (opts: DaemonTokenOptions) => {
      const ctx = getContext();
      const ensured = await ensureDaemonToken({ rotate: Boolean(opts.rotate) });
      if (ensured.warning) ctx.output.warn(ensured.warning);
      ctx.output.data(
        {
          token: ensured.token,
          created: ensured.created,
          source: ensured.source,
        },
        () => ensured.token,
      );
    });
}
