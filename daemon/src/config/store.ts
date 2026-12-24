import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { getConfigPath } from "./paths";

export const DEFAULT_ARI_BASE_URL = "https://ari.hackclub.com";
export const BASE_URL_ENV_VAR = "ARI_BASE_URL";

export const DEFAULT_DECISIONS_ENDPOINTS = {
  jev: "https://api.typesafe.ai/v1/systemone",
  gemini: "https://generativelanguage.googleapis.com/v1beta/decisions",
} as const;

export const DEFAULT_DECISIONS_MODELS = {
  jev: "jev-latest",
  gemini: "gemini-decision-2",
} as const;

const httpUrlSchema = z
  .string()
  .url()
  .refine((val) => {
    try {
      const protocol = new URL(val).protocol;
      return protocol === "http:" || protocol === "https:";
    } catch {
      return false;
    }
  }, "Must be an http:// or https:// URL");

export const decisionProviderSchema = z.enum(["jev", "gemini"]);
export type DecisionProvider = z.infer<typeof decisionProviderSchema>;

export const decisionsConfigSchema = z.object({
  provider: decisionProviderSchema.optional(),
  endpoint: httpUrlSchema.optional(),
  model: z.string().min(1).optional(),
});
export type DecisionsConfig = z.infer<typeof decisionsConfigSchema>;

export interface ResolvedDecisionsConfig {
  provider: DecisionProvider;
  endpoint: string;
  model: string;
}

export const configSchema = z.object({
  ariBaseUrl: httpUrlSchema.optional(),
  defaultProgram: z.string().min(1).optional(),
  decisions: decisionsConfigSchema.optional(),
});
export type AshConfig = z.infer<typeof configSchema>;

export class ConfigError extends Error {
  readonly code = "CONFIG_ERROR";
  readonly exitCode = 2;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "ConfigError";
  }
}

function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const where = issue.path.length > 0 ? issue.path.join(".") : "root";
      return `${where}: ${issue.message}`;
    })
    .join("; ");
}

function isErrnoCode(err: unknown, code: string): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === code
  );
}

export async function readConfig(configPath: string = getConfigPath()): Promise<AshConfig> {
  let rawText: string;
  try {
    rawText = await readFile(configPath, "utf8");
  } catch (err) {
    if (isErrnoCode(err, "ENOENT")) {
      return {};
    }
    throw new ConfigError(
      `Failed to read config at ${configPath}: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawText);
  } catch (err) {
    throw new ConfigError(
      `Invalid JSON in config at ${configPath}: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }

  const result = configSchema.safeParse(parsedJson);
  if (!result.success) {
    throw new ConfigError(`Invalid config at ${configPath}: ${formatZodIssues(result.error)}`);
  }

  return result.data;
}

export async function writeConfig(
  config: AshConfig,
  configPath: string = getConfigPath(),
): Promise<void> {
  const result = configSchema.safeParse(config);
  if (!result.success) {
    throw new ConfigError(`Invalid config: ${formatZodIssues(result.error)}`);
  }

  const dir = path.dirname(configPath);
  await mkdir(dir, { recursive: true });

  const tmpPath = path.join(dir, `.config.${randomBytes(6).toString("hex")}.tmp`);
  const payload = `${JSON.stringify(result.data, null, 2)}\n`;

  try {
    await writeFile(tmpPath, payload, "utf8");
    await rename(tmpPath, configPath);
  } catch (err) {
    await unlink(tmpPath).catch(() => {});
    throw new ConfigError(
      `Failed to write config at ${configPath}: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}

export function normalizeBaseUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  const parsed = httpUrlSchema.safeParse(trimmed);
  if (!parsed.success) {
    throw new ConfigError(`Invalid Ari base URL "${rawUrl}": ${formatZodIssues(parsed.error)}`);
  }
  return trimmed.replace(/\/+$/, "");
}

export function resolveBaseUrl(
  config: AshConfig,
  flagValue?: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const candidate =
    flagValue?.trim() ||
    env[BASE_URL_ENV_VAR]?.trim() ||
    config.ariBaseUrl?.trim() ||
    DEFAULT_ARI_BASE_URL;
  return normalizeBaseUrl(candidate);
}

export function resolveDecisionsConfig(config: AshConfig): ResolvedDecisionsConfig | null {
  const provider = config.decisions?.provider;
  if (!provider) {
    return null;
  }
  const endpointRaw = config.decisions?.endpoint?.trim() || DEFAULT_DECISIONS_ENDPOINTS[provider];
  const endpointParsed = httpUrlSchema.safeParse(endpointRaw);
  if (!endpointParsed.success) {
    throw new ConfigError(
      `Invalid decisions endpoint URL "${endpointRaw}": ${formatZodIssues(endpointParsed.error)}`,
    );
  }
  const model = config.decisions?.model?.trim() || DEFAULT_DECISIONS_MODELS[provider];
  return {
    provider,
    endpoint: endpointRaw,
    model,
  };
}
