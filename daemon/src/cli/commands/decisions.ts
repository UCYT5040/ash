import type { Command } from "commander";
import {
  deleteDecisionApiKey,
  normalizeApiKey,
  saveDecisionApiKey,
} from "../../config/credentials";
import {
  decisionProviderSchema,
  DEFAULT_DECISIONS_ENDPOINTS,
  DEFAULT_DECISIONS_MODELS,
  resolveDecisionsConfig,
  writeConfig,
  type DecisionProvider,
} from "../../config/store";
import { UsageError, type CliContext } from "../context";

interface DecisionsLoginOptions {
  provider?: string;
  endpoint?: string;
  model?: string;
  keyStdin?: boolean;
}

interface DecisionsLogoutOptions {
  provider?: string;
}

async function readStdinAll(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function promptVisible(label: string): Promise<string> {
  const stdin = process.stdin;
  const stderr = process.stderr;
  stderr.write(label);
  stdin.resume();

  return await new Promise<string>((resolve, reject) => {
    let buffer = "";
    const onData = (chunk: Buffer | string) => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const newlineIdx = buffer.search(/\r?\n/);
      if (newlineIdx !== -1) {
        stdin.off("data", onData);
        stdin.pause();
        resolve(buffer.slice(0, newlineIdx));
      }
    };
    const onEnd = () => {
      stdin.off("data", onData);
      stdin.pause();
      resolve(buffer);
    };
    const onErr = (err: Error) => {
      stdin.off("data", onData);
      stdin.pause();
      reject(err);
    };
    stdin.on("data", onData);
    stdin.once("end", onEnd);
    stdin.once("error", onErr);
  });
}

async function promptHidden(label: string): Promise<string> {
  const stdin = process.stdin;
  const stderr = process.stderr;

  stderr.write(label);

  if (typeof stdin.setRawMode !== "function") {
    throw new UsageError(
      "Interactive hidden prompt is unavailable; pipe the API key with --key-stdin.",
    );
  }

  const wasRaw = Boolean(stdin.isRaw);
  stdin.setRawMode(true);
  stdin.resume();

  return await new Promise<string>((resolve, reject) => {
    let buffer = "";

    const cleanup = () => {
      stdin.off("data", onData);
      stdin.setRawMode(wasRaw);
      stdin.pause();
    };

    const finish = () => {
      cleanup();
      stderr.write("\n");
      resolve(buffer);
    };

    const abort = () => {
      cleanup();
      stderr.write("\n");
      reject(new UsageError("Cancelled."));
    };

    const onData = (chunk: Buffer | string) => {
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      for (const char of text) {
        if (char === "\r" || char === "\n") {
          finish();
          return;
        }
        if (char === "\u0003") {
          abort();
          return;
        }
        if (char === "\u0004") {
          if (buffer.length > 0) finish();
          else abort();
          return;
        }
        if (char === "\u007f" || char === "\b") {
          if (buffer.length > 0) buffer = buffer.slice(0, -1);
          continue;
        }
        if (char.charCodeAt(0) < 0x20) {
          continue;
        }
        buffer += char;
      }
    };

    stdin.on("data", onData);
  });
}

function parseProvider(raw: string): DecisionProvider {
  const parsed = decisionProviderSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new UsageError(`Provider must be "jev" or "gemini" (got "${raw}").`);
  }
  return parsed.data;
}

export function registerDecisionsCommands(
  program: Command,
  getContext: () => CliContext,
): void {
  const decisions = program
    .command("decisions")
    .description("Configure Jev or Gemini Decisions provider settings and API keys");

  decisions
    .command("login")
    .description("Select a decision provider and store its API key")
    .option("--provider <provider>", "decision provider: jev or gemini")
    .option("--endpoint <url>", "override full POST endpoint URL for this provider")
    .option("--model <id>", "override model ID for this provider")
    .option("--key-stdin", "read the API key from stdin")
    .action(async (opts: DecisionsLoginOptions) => {
      const ctx = getContext();
      const shouldReadStdin = Boolean(opts.keyStdin) || !process.stdin.isTTY;

      let provider: DecisionProvider;
      if (opts.provider) {
        provider = parseProvider(opts.provider);
      } else if (shouldReadStdin) {
        throw new UsageError(
          "--provider <jev|gemini> is required when reading the API key from stdin.",
        );
      } else {
        const answer = await promptVisible("Decision provider (jev or gemini): ");
        provider = parseProvider(answer);
      }

      const rawKey = shouldReadStdin
        ? await readStdinAll()
        : await promptHidden(`${provider} API key (input hidden): `);
      const apiKey = normalizeApiKey(rawKey);

      const config = await ctx.loadConfig();
      const nextEndpoint = opts.endpoint?.trim();
      const nextModel = opts.model?.trim();

      const nextConfig = {
        ...config,
        decisions: {
          provider,
          ...(nextEndpoint ? { endpoint: nextEndpoint } : {}),
          ...(nextModel ? { model: nextModel } : {}),
        },
      };

      // Validate resolved endpoint/model before persisting credentials.
      const resolved = resolveDecisionsConfig(nextConfig)!;
      await writeConfig(nextConfig, ctx.getConfigPath());

      const saved = await saveDecisionApiKey(provider, apiKey);
      if (saved.warning) {
        ctx.output.warn(saved.warning);
      }

      const result = {
        ok: true,
        provider: resolved.provider,
        endpoint: resolved.endpoint,
        model: resolved.model,
        backend: saved.backend,
        ...(saved.filePath ? { filePath: saved.filePath } : {}),
      };

      ctx.output.data(result, (res) => {
        const location =
          res.backend === "keychain" ? "OS secret store" : res.filePath ?? "credentials file";
        return [
          `Configured decision provider: ${res.provider}`,
          `Endpoint: ${res.endpoint}`,
          `Model: ${res.model}`,
          `API key saved to: ${location}`,
        ].join("\n");
      });
    });

  decisions
    .command("status")
    .description("Show resolved decision provider configuration and API key source")
    .action(async () => {
      const ctx = getContext();
      const resolution = await ctx.getDecisionClient();

      const payload = {
        configured: Boolean(resolution.client),
        provider: resolution.config?.provider ?? null,
        endpoint: resolution.config?.endpoint ?? null,
        model: resolution.config?.model ?? null,
        keySource: resolution.credential?.source ?? null,
        ...(resolution.credential?.envVar ? { envVar: resolution.credential.envVar } : {}),
        ...(resolution.reason ? { reason: resolution.reason } : {}),
      };

      ctx.output.data(payload, (p) => {
        if (!p.provider) {
          return `Not configured. Run \`ash decisions login\` (providers: jev, gemini).`;
        }
        const keyInfo = p.keySource
          ? p.keySource === "env"
            ? `env (${p.envVar})`
            : p.keySource === "keychain"
              ? "OS secret store (Bun.secrets)"
              : "plaintext fallback file"
          : "missing";
        return [
          `Provider: ${p.provider}`,
          `Endpoint: ${p.endpoint} (default: ${DEFAULT_DECISIONS_ENDPOINTS[p.provider]})`,
          `Model: ${p.model} (default: ${DEFAULT_DECISIONS_MODELS[p.provider]})`,
          `API key: ${keyInfo}`,
        ].join("\n");
      });
    });

  decisions
    .command("logout")
    .description("Remove a stored decision provider API key")
    .option("--provider <provider>", "decision provider: jev or gemini (defaults to configured)")
    .action(async (opts: DecisionsLogoutOptions) => {
      const ctx = getContext();
      let provider: DecisionProvider | undefined;
      if (opts.provider) {
        provider = parseProvider(opts.provider);
      } else {
        const config = await ctx.loadConfig();
        provider = config.decisions?.provider;
      }

      if (!provider) {
        throw new UsageError(
          "No decision provider configured. Pass --provider <jev|gemini>.",
        );
      }

      const result = await deleteDecisionApiKey(provider);
      for (const warning of result.warnings) {
        ctx.output.warn(warning);
      }

      ctx.output.data({ provider, ...result }, (res) => {
        const parts: string[] = [];
        if (res.deletedFromKeychain) parts.push("OS secret store");
        if (res.deletedFromFile) parts.push("credentials file");
        if (parts.length === 0) {
          return `No stored API key found for "${res.provider}".`;
        }
        return `Removed "${res.provider}" API key from ${parts.join(" and ")}.`;
      });
    });
}
