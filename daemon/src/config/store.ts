import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  DEFAULT_DAEMON_PORT,
  DEFAULT_HORIZONS_BASE_URL,
  RejectMessagesConfigSchema,
} from "@ash/shared";
import { z } from "zod";
import { getConfigPath } from "./paths";

export { DEFAULT_DAEMON_PORT };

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

export const DEFAULT_BINARY_IMAGE = "debian:bookworm-slim";
export const DEFAULT_MEMORY_LIMIT = "1g";
export const DEFAULT_CPU_LIMIT = 2;
export const DEFAULT_PIDS_LIMIT = 256;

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

export const runnerBackendSchema = z.enum(["auto", "podman", "docker", "bottles", "host"]);
export type RunnerBackendOption = z.infer<typeof runnerBackendSchema>;

export const runnerConfigSchema = z.object({
  backend: runnerBackendSchema.optional(),
  defaultImage: z.string().min(1).optional(),
  memoryLimit: z.string().min(1).optional(),
  cpuLimit: z.number().positive().optional(),
  pidsLimit: z.number().int().positive().optional(),
  terminal: z.string().min(1).optional(),
  browser: z.enum(["default", "chromium"]).optional(),
  chromiumPath: z.string().min(1).optional(),
  bottleName: z.string().min(1).optional(),
});
export type RunnerConfig = z.infer<typeof runnerConfigSchema>;

export interface ResolvedRunnerConfig {
  backend: RunnerBackendOption;
  defaultImage?: string;
  memoryLimit: string;
  cpuLimit: number;
  pidsLimit: number;
  terminal?: string;
  browser: "default" | "chromium";
  chromiumPath?: string;
  bottleName?: string;
}

export const acpProviderSchema = z.enum(["opencode", "antigravity", "claude", "grok"]);
export type AcpProvider = z.infer<typeof acpProviderSchema>;

export const acpConfigSchema = z.object({
  provider: acpProviderSchema.optional(),
  model: z.string().min(1).optional(),
});
export type AcpConfig = z.infer<typeof acpConfigSchema>;

export interface ResolvedAcpConfig {
  provider: AcpProvider;
  model: string;
}

export const coordinatorConfigSchema = z.object({
  url: httpUrlSchema.optional(),
  daemonId: z.string().min(1).optional(),
  reviewerId: z.string().min(1).optional(),
});
export type CoordinatorConfig = z.infer<typeof coordinatorConfigSchema>;

export interface ResolvedCoordinatorConfig {
  url: string;
  daemonId: string;
  reviewerId: string;
}

export const backgroundModeSchema = z.enum(["triage", "checks"]);
export type BackgroundMode = z.infer<typeof backgroundModeSchema>;

export const daemonConfigSchema = z.object({
  port: z.number().int().min(1024).max(65535).optional(),
  allowedOrigins: z.array(httpUrlSchema).optional(),
  enrolledPrograms: z.array(z.string().min(1)).optional(),
  backgroundTriageConcurrency: z.number().int().min(0).max(8).optional(),
  backgroundMode: backgroundModeSchema.optional(),
});
export type DaemonConfig = z.infer<typeof daemonConfigSchema>;

export interface ResolvedDaemonConfig {
  port: number;
  allowedOrigins: string[];
  enrolledPrograms: string[];
  backgroundTriageConcurrency: number;
  backgroundMode: BackgroundMode;
}

export const configSchema = z.object({
  ariBaseUrl: httpUrlSchema.optional(),
  horizonsBaseUrl: httpUrlSchema.optional(),
  defaultProgram: z.string().min(1).optional(),
  decisions: decisionsConfigSchema.optional(),
  runner: runnerConfigSchema.optional(),
  acp: acpConfigSchema.optional(),
  coordinator: coordinatorConfigSchema.optional(),
  daemon: daemonConfigSchema.optional(),
  rejectMessages: RejectMessagesConfigSchema.partial().optional(),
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

export function resolveRunnerConfig(config: AshConfig): ResolvedRunnerConfig {
  return {
    backend: config.runner?.backend ?? "auto",
    ...(config.runner?.defaultImage?.trim()
      ? { defaultImage: config.runner.defaultImage.trim() }
      : {}),
    memoryLimit: config.runner?.memoryLimit?.trim() || DEFAULT_MEMORY_LIMIT,
    cpuLimit: config.runner?.cpuLimit ?? DEFAULT_CPU_LIMIT,
    pidsLimit: config.runner?.pidsLimit ?? DEFAULT_PIDS_LIMIT,
    ...(config.runner?.terminal?.trim()
      ? { terminal: config.runner.terminal.trim() }
      : {}),
    browser: config.runner?.browser ?? "default",
    ...(config.runner?.chromiumPath?.trim()
      ? { chromiumPath: config.runner.chromiumPath.trim() }
      : {}),
    ...(config.runner?.bottleName?.trim()
      ? { bottleName: config.runner.bottleName.trim() }
      : {}),
  };
}

// Returns null unless BOTH provider and model are explicitly configured (no defaults).
export function resolveAcpConfig(config: AshConfig): ResolvedAcpConfig | null {
  const provider = config.acp?.provider;
  const model = config.acp?.model?.trim();
  if (!provider || !model) {
    return null;
  }
  return { provider, model };
}

export function resolveCoordinatorConfig(
  config: AshConfig,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedCoordinatorConfig | null {
  const urlRaw = env.ASH_COORDINATOR_URL?.trim() || config.coordinator?.url?.trim();
  const daemonId = config.coordinator?.daemonId?.trim();
  const reviewerId = config.coordinator?.reviewerId?.trim();
  if (!urlRaw || !daemonId || !reviewerId) {
    return null;
  }
  return {
    url: normalizeBaseUrl(urlRaw),
    daemonId,
    reviewerId,
  };
}

export function resolveDaemonConfig(config: AshConfig): ResolvedDaemonConfig {
  return {
    port: config.daemon?.port ?? DEFAULT_DAEMON_PORT,
    allowedOrigins: [...new Set((config.daemon?.allowedOrigins ?? []).map((u) => u.trim()).filter(Boolean))],
    enrolledPrograms: [...new Set((config.daemon?.enrolledPrograms ?? []).map((p) => p.trim()).filter(Boolean))],
    backgroundTriageConcurrency: config.daemon?.backgroundTriageConcurrency ?? 0,
    backgroundMode: config.daemon?.backgroundMode ?? "triage",
  };
}

export function resolveHorizonsBaseUrl(
  config: AshConfig,
  env: NodeJS.ProcessEnv = process.env,
): string {
  const candidate =
    env.HORIZONS_BASE_URL?.trim() ||
    config.horizonsBaseUrl?.trim() ||
    DEFAULT_HORIZONS_BASE_URL;
  return normalizeBaseUrl(candidate);
}
