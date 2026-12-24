import type { Command } from "commander";
import {
  ACP_PROVIDER_SPECS,
  detectAcpProviders,
  listProviderModels,
} from "../../acp/providers";
import { acpProviderSchema, writeConfig, type AcpProvider } from "../../config/store";
import { UsageError, type CliContext } from "../context";
import { formatTable } from "../output";

interface AcpSetOptions {
  provider?: string;
  model?: string;
}

async function promptLine(label: string): Promise<string> {
  process.stderr.write(label);
  process.stdin.resume();

  return await new Promise<string>((resolve, reject) => {
    let buffer = "";
    const onData = (chunk: Buffer | string) => {
      buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const nl = buffer.search(/\r?\n/);
      if (nl !== -1) {
        process.stdin.off("data", onData);
        process.stdin.pause();
        resolve(buffer.slice(0, nl).trim());
      }
    };
    const onEnd = () => {
      process.stdin.off("data", onData);
      process.stdin.pause();
      resolve(buffer.trim());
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
}

function parseAcpProvider(raw: string): AcpProvider {
  const parsed = acpProviderSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new UsageError(
      `Provider must be one of: ${ACP_PROVIDER_SPECS.map((s) => s.id).join(", ")} (got "${raw}").`,
    );
  }
  return parsed.data;
}

export function registerAcpCommands(
  program: Command,
  getContext: () => CliContext,
): void {
  const acp = program
    .command("acp")
    .description("Detect and configure ACP agent providers and models (no defaults are assumed)");

  acp
    .command("providers")
    .description("List supported ACP providers and show which ones are installed")
    .action(async () => {
      const ctx = getContext();
      const config = await ctx.loadConfig();
      const detected = detectAcpProviders();
      const byId = new Map(detected.map((d) => [d.id, d]));

      const rows = ACP_PROVIDER_SPECS.map((spec) => {
        const found = byId.get(spec.id);
        return {
          id: spec.id,
          label: spec.label,
          installed: Boolean(found),
          binaryPath: found?.binaryPath ?? null,
          supportsModelList: spec.supportsModelList,
          configured: config.acp?.provider === spec.id,
          model: config.acp?.provider === spec.id ? (config.acp.model ?? null) : null,
        };
      });

      ctx.output.data(rows, (items) =>
        formatTable(
          ["ID", "PROVIDER", "STATUS", "CONFIGURED", "PATH"],
          items.map((item) => [
            item.id,
            item.label,
            item.installed ? "installed" : "missing",
            item.configured ? (item.model ? `yes (${item.model})` : "yes") : "-",
            item.binaryPath ?? "-",
          ]),
        ),
      );
    });

  acp
    .command("set")
    .description("Configure ACP provider and model in config.json")
    .option("--provider <id>", "provider ID: opencode, antigravity, claude, or grok")
    .option("--model <id>", "model ID to use with the selected provider")
    .action(async (opts: AcpSetOptions) => {
      const ctx = getContext();
      const config = await ctx.loadConfig();
      const detected = detectAcpProviders();

      let provider: AcpProvider;
      if (opts.provider) {
        provider = parseAcpProvider(opts.provider);
      } else {
        if (!process.stdin.isTTY) {
          throw new UsageError(
            "Both --provider and --model are required in non-interactive mode.",
          );
        }
        if (detected.length === 0) {
          throw new UsageError(
            "No supported ACP provider binaries were found in PATH (opencode, agy/antigravity, claude, grok).",
          );
        }
        ctx.output.info("Detected ACP providers:");
        detected.forEach((d, idx) => {
          ctx.output.info(`  ${idx + 1}. ${d.label} (${d.id}) — ${d.binaryPath}`);
        });
        const raw = await promptLine("Provider (number or ID): ");
        if (/^\d+$/.test(raw)) {
          const picked = detected[Number.parseInt(raw, 10) - 1];
          if (!picked) {
            throw new UsageError(`Invalid selection "${raw}".`);
          }
          provider = picked.id;
        } else {
          provider = parseAcpProvider(raw);
        }
      }

      const installed = detected.find((d) => d.id === provider);
      if (!installed) {
        ctx.output.warn(`Provider "${provider}" was not found in PATH on this machine.`);
      }

      let model = opts.model?.trim();
      if (!model) {
        if (!process.stdin.isTTY) {
          throw new UsageError("--model <id> is required in non-interactive mode.");
        }

        const models = installed ? await listProviderModels(provider) : [];
        if (models.length > 0) {
          const preview = models.slice(0, 20);
          ctx.output.info(`Available models for ${provider} (showing ${preview.length} of ${models.length}):`);
          preview.forEach((m, idx) => {
            ctx.output.info(`  ${idx + 1}. ${m}`);
          });
          ctx.output.info("  (You can also enter any model ID manually.)");
        }
        const rawModel = await promptLine("Model (number or ID): ");
        if (/^\d+$/.test(rawModel) && models.length > 0) {
          const picked = models[Number.parseInt(rawModel, 10) - 1];
          if (!picked) {
            throw new UsageError(`Invalid model selection "${rawModel}".`);
          }
          model = picked;
        } else {
          model = rawModel;
        }
      }

      if (!model) {
        throw new UsageError("Model ID cannot be empty.");
      }

      const nextConfig = {
        ...config,
        acp: { provider, model },
      };
      await writeConfig(nextConfig, ctx.getConfigPath());

      ctx.output.data(
        { ok: true, provider, model, configPath: ctx.getConfigPath() },
        (res) => `Configured ACP provider "${res.provider}" with model "${res.model}" in ${res.configPath}.`,
      );
    });

  acp
    .command("clear")
    .description("Remove configured ACP provider and model from config.json")
    .action(async () => {
      const ctx = getContext();
      const config = await ctx.loadConfig();
      const had = Boolean(config.acp?.provider || config.acp?.model);
      const nextConfig = { ...config };
      delete nextConfig.acp;
      await writeConfig(nextConfig, ctx.getConfigPath());

      ctx.output.data(
        { ok: true, cleared: had, configPath: ctx.getConfigPath() },
        (res) =>
          res.cleared
            ? `Cleared ACP configuration from ${res.configPath}.`
            : `No ACP configuration was present in ${res.configPath}.`,
      );
    });
}
