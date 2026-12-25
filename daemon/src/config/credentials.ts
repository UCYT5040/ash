import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { getCredentialsFilePath } from "./paths";
import type { DecisionProvider } from "./store";

export const CREDENTIAL_ENV_VAR = "ARI_COOKIE";
export const DECISIONS_KEY_ENV_VAR = "ASH_DECISIONS_API_KEY";
export const JEV_KEY_ENV_VAR = "TYPESAFE_API_KEY";
export const GEMINI_KEY_ENV_VAR = "GEMINI_API_KEY";
export const COORDINATOR_TOKEN_ENV_VAR = "ASH_COORDINATOR_TOKEN";
export const DAEMON_TOKEN_ENV_VAR = "ASH_DAEMON_TOKEN";
export const HORIZONS_COOKIE_ENV_VAR = "HORIZONS_COOKIE";

export const SECRET_SERVICE = "ash";
export const SECRET_ACCOUNT = "ari-cookie";
export const COORDINATOR_TOKEN_SECRET_ACCOUNT = "coordinator-token";
export const DAEMON_TOKEN_SECRET_ACCOUNT = "daemon-token";
export const HORIZONS_COOKIE_SECRET_ACCOUNT = "horizons-cookie";

export function decisionKeyEnvVar(provider: DecisionProvider): string {
  return provider === "jev" ? JEV_KEY_ENV_VAR : GEMINI_KEY_ENV_VAR;
}

export function decisionSecretAccount(provider: DecisionProvider): string {
  return `decisions-api-key-${provider}`;
}

const credentialsFileSchema = z.object({
  ariCookie: z.string().min(1).optional(),
  horizonsCookie: z.string().min(1).optional(),
  coordinatorToken: z.string().min(1).optional(),
  daemonToken: z.string().min(1).optional(),
  decisionApiKeys: z
    .object({
      jev: z.string().min(1).optional(),
      gemini: z.string().min(1).optional(),
    })
    .optional(),
});
type CredentialsFileData = z.infer<typeof credentialsFileSchema>;

export interface SecretStore {
  get(options: { service: string; name: string }): Promise<string | null>;
  set(options: { service: string; name: string; value: string }): Promise<void>;
  delete(options: { service: string; name: string }): Promise<boolean>;
}

const defaultSecretStore: SecretStore = {
  get: (options) => Bun.secrets.get(options),
  set: (options) => Bun.secrets.set(options),
  delete: (options) => Bun.secrets.delete(options),
};

export type CredentialSource = "env" | "keychain" | "file";

export interface LoadedCredential {
  value: string;
  source: CredentialSource;
  envVar?: string;
  filePath?: string;
  fileMode?: number;
  keychainError?: string;
}

export interface SaveCredentialResult {
  backend: "keychain" | "file";
  filePath?: string;
  warning?: string;
}

export interface DeleteCredentialResult {
  deletedFromKeychain: boolean;
  deletedFromFile: boolean;
  envStillSet: boolean;
  warnings: string[];
}

export interface CredentialOptions {
  env?: NodeJS.ProcessEnv;
  secretStore?: SecretStore;
  filePath?: string;
  platform?: NodeJS.Platform;
}

export class CredentialError extends Error {
  readonly code = "CREDENTIAL_ERROR";
  readonly exitCode = 2;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "CredentialError";
  }
}

function isErrnoCode(err: unknown, code: string): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: unknown }).code === code
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function normalizeCookie(raw: string): string {
  let value = raw.trim();
  if (/^cookie:\s*/i.test(value)) {
    value = value.replace(/^cookie:\s*/i, "").trim();
  }
  if (value.length === 0) {
    throw new CredentialError("Session cookie cannot be empty.");
  }
  if (/[\r\n]/.test(value)) {
    throw new CredentialError("Session cookie must not contain newline characters.");
  }
  // Accept DevTools/JSON-style `name:"value"` or `name:value` when pasting a single cookie entry.
  if (!value.includes("=") && !value.includes(";")) {
    const colonPair = value.match(/^([!#$%&'*+\-.^_`|~0-9A-Za-z]+)\s*:\s*(.+)$/);
    if (colonPair && colonPair[1] && colonPair[2]) {
      const cookieName = colonPair[1];
      let cookieValue = colonPair[2].trim();
      if (
        (cookieValue.startsWith('"') && cookieValue.endsWith('"')) ||
        (cookieValue.startsWith("'") && cookieValue.endsWith("'"))
      ) {
        cookieValue = cookieValue.slice(1, -1);
      }
      if (cookieValue.length === 0) {
        throw new CredentialError(`Session cookie "${cookieName}" cannot have an empty value.`);
      }
      value = `${cookieName}=${cookieValue}`;
    }
  }
  return value;
}

export function normalizeApiKey(raw: string): string {
  const value = raw.trim();
  if (value.length === 0) {
    throw new CredentialError("API key cannot be empty.");
  }
  if (/[\r\n]/.test(value)) {
    throw new CredentialError("API key must not contain newline characters.");
  }
  return value;
}

async function readFallbackFileData(
  filePath: string,
  platform: NodeJS.Platform,
): Promise<{ data: CredentialsFileData; mode?: number } | null> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (err) {
    if (isErrnoCode(err, "ENOENT")) {
      return null;
    }
    throw new CredentialError(`Failed to read credentials file at ${filePath}: ${errorMessage(err)}`, {
      cause: err,
    });
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(text);
  } catch (err) {
    throw new CredentialError(`Invalid JSON in credentials file at ${filePath}: ${errorMessage(err)}`, {
      cause: err,
    });
  }

  const parsed = credentialsFileSchema.safeParse(parsedJson);
  if (!parsed.success) {
    throw new CredentialError(`Invalid format in credentials file at ${filePath}.`);
  }

  let mode: number | undefined;
  if (platform !== "win32") {
    const info = await stat(filePath);
    mode = info.mode & 0o777;
  }

  return { data: parsed.data, mode };
}

function isFileDataEmpty(data: CredentialsFileData): boolean {
  return (
    !data.ariCookie &&
    !data.horizonsCookie &&
    !data.coordinatorToken &&
    !data.daemonToken &&
    !data.decisionApiKeys?.jev &&
    !data.decisionApiKeys?.gemini
  );
}

async function writeFallbackFileData(
  filePath: string,
  data: CredentialsFileData,
  platform: NodeJS.Platform,
): Promise<void> {
  const cleaned: CredentialsFileData = {};
  if (data.ariCookie) {
    cleaned.ariCookie = data.ariCookie;
  }
  if (data.horizonsCookie) {
    cleaned.horizonsCookie = data.horizonsCookie;
  }
  if (data.coordinatorToken) {
    cleaned.coordinatorToken = data.coordinatorToken;
  }
  if (data.daemonToken) {
    cleaned.daemonToken = data.daemonToken;
  }
  const decisionApiKeys: { jev?: string; gemini?: string } = {};
  if (data.decisionApiKeys?.jev) decisionApiKeys.jev = data.decisionApiKeys.jev;
  if (data.decisionApiKeys?.gemini) decisionApiKeys.gemini = data.decisionApiKeys.gemini;
  if (Object.keys(decisionApiKeys).length > 0) {
    cleaned.decisionApiKeys = decisionApiKeys;
  }

  if (isFileDataEmpty(cleaned)) {
    await unlink(filePath).catch(() => {});
    return;
  }

  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true, mode: platform === "win32" ? undefined : 0o700 });

  const tmpPath = path.join(dir, `.credentials.${randomBytes(6).toString("hex")}.tmp`);
  const content = `${JSON.stringify(cleaned, null, 2)}\n`;

  try {
    await writeFile(tmpPath, content, { encoding: "utf8", mode: 0o600 });
    if (platform !== "win32") {
      await chmod(tmpPath, 0o600);
    }
    await rename(tmpPath, filePath);
    if (platform !== "win32") {
      await chmod(filePath, 0o600);
    }
  } catch (err) {
    await unlink(tmpPath).catch(() => {});
    throw new CredentialError(`Failed to write credentials file at ${filePath}: ${errorMessage(err)}`, {
      cause: err,
    });
  }
}

async function updateFallbackFile(
  filePath: string,
  platform: NodeJS.Platform,
  mutate: (current: CredentialsFileData) => boolean,
): Promise<boolean> {
  const existing = await readFallbackFileData(filePath, platform);
  const current: CredentialsFileData = existing
    ? {
        ...existing.data,
        ...(existing.data.decisionApiKeys
          ? { decisionApiKeys: { ...existing.data.decisionApiKeys } }
          : {}),
      }
    : {};
  const changed = mutate(current);
  if (!changed) {
    return false;
  }
  await writeFallbackFileData(filePath, current, platform);
  return true;
}

export async function loadAriCookie(options: CredentialOptions = {}): Promise<LoadedCredential | null> {
  const env = options.env ?? process.env;
  const secretStore = options.secretStore ?? defaultSecretStore;
  const platform = options.platform ?? process.platform;
  const filePath = options.filePath ?? getCredentialsFilePath(undefined, { env, platform });

  const envValue = env[CREDENTIAL_ENV_VAR];
  if (envValue && envValue.trim().length > 0) {
    return {
      value: normalizeCookie(envValue),
      source: "env",
      envVar: CREDENTIAL_ENV_VAR,
    };
  }

  let keychainError: string | undefined;
  try {
    const stored = await secretStore.get({
      service: SECRET_SERVICE,
      name: SECRET_ACCOUNT,
    });
    if (stored && stored.trim().length > 0) {
      return {
        value: normalizeCookie(stored),
        source: "keychain",
      };
    }
  } catch (err) {
    keychainError = errorMessage(err);
  }

  const fileData = await readFallbackFileData(filePath, platform);
  if (fileData?.data.ariCookie) {
    return {
      value: normalizeCookie(fileData.data.ariCookie),
      source: "file",
      filePath,
      fileMode: fileData.mode,
      keychainError,
    };
  }

  return null;
}

export async function saveAriCookie(
  rawCookie: string,
  options: CredentialOptions = {},
): Promise<SaveCredentialResult> {
  const env = options.env ?? process.env;
  const secretStore = options.secretStore ?? defaultSecretStore;
  const platform = options.platform ?? process.platform;
  const filePath = options.filePath ?? getCredentialsFilePath(undefined, { env, platform });
  const cookie = normalizeCookie(rawCookie);

  try {
    await secretStore.set({
      service: SECRET_SERVICE,
      name: SECRET_ACCOUNT,
      value: cookie,
    });
    // Clean up any stale plaintext cookie entry while preserving stored decision API keys.
    await updateFallbackFile(filePath, platform, (data) => {
      if (!data.ariCookie) return false;
      delete data.ariCookie;
      return true;
    }).catch(() => {});
    return { backend: "keychain" };
  } catch (err) {
    const reason = errorMessage(err);
    await updateFallbackFile(filePath, platform, (data) => {
      data.ariCookie = cookie;
      return true;
    });
    return {
      backend: "file",
      filePath,
      warning: `OS secret store unavailable (${reason}); saved cookie to ${filePath} with mode 0600.`,
    };
  }
}

export async function deleteAriCookie(
  options: CredentialOptions = {},
): Promise<DeleteCredentialResult> {
  const env = options.env ?? process.env;
  const secretStore = options.secretStore ?? defaultSecretStore;
  const platform = options.platform ?? process.platform;
  const filePath = options.filePath ?? getCredentialsFilePath(undefined, { env, platform });

  const warnings: string[] = [];
  let deletedFromKeychain = false;
  let deletedFromFile = false;

  try {
    deletedFromKeychain = await secretStore.delete({
      service: SECRET_SERVICE,
      name: SECRET_ACCOUNT,
    });
  } catch (err) {
    warnings.push(`Could not clear OS secret store: ${errorMessage(err)}`);
  }

  try {
    deletedFromFile = await updateFallbackFile(filePath, platform, (data) => {
      if (!data.ariCookie) return false;
      delete data.ariCookie;
      return true;
    });
  } catch (err) {
    warnings.push(`Could not update credentials file at ${filePath}: ${errorMessage(err)}`);
  }

  const envStillSet = Boolean(env[CREDENTIAL_ENV_VAR] && env[CREDENTIAL_ENV_VAR].trim().length > 0);
  if (envStillSet) {
    warnings.push(`${CREDENTIAL_ENV_VAR} is still set in your environment and will continue to be used.`);
  }

  return {
    deletedFromKeychain,
    deletedFromFile,
    envStillSet,
    warnings,
  };
}

export async function loadDecisionApiKey(
  provider: DecisionProvider,
  options: CredentialOptions = {},
): Promise<LoadedCredential | null> {
  const env = options.env ?? process.env;
  const secretStore = options.secretStore ?? defaultSecretStore;
  const platform = options.platform ?? process.platform;
  const filePath = options.filePath ?? getCredentialsFilePath(undefined, { env, platform });

  const genericEnv = env[DECISIONS_KEY_ENV_VAR];
  if (genericEnv && genericEnv.trim().length > 0) {
    return {
      value: normalizeApiKey(genericEnv),
      source: "env",
      envVar: DECISIONS_KEY_ENV_VAR,
    };
  }

  const provEnvVar = decisionKeyEnvVar(provider);
  const provEnv = env[provEnvVar];
  if (provEnv && provEnv.trim().length > 0) {
    return {
      value: normalizeApiKey(provEnv),
      source: "env",
      envVar: provEnvVar,
    };
  }

  let keychainError: string | undefined;
  try {
    const stored = await secretStore.get({
      service: SECRET_SERVICE,
      name: decisionSecretAccount(provider),
    });
    if (stored && stored.trim().length > 0) {
      return {
        value: normalizeApiKey(stored),
        source: "keychain",
      };
    }
  } catch (err) {
    keychainError = errorMessage(err);
  }

  const fileData = await readFallbackFileData(filePath, platform);
  const fileKey = fileData?.data.decisionApiKeys?.[provider];
  if (fileKey) {
    return {
      value: normalizeApiKey(fileKey),
      source: "file",
      filePath,
      fileMode: fileData.mode,
      keychainError,
    };
  }

  return null;
}

export async function saveDecisionApiKey(
  provider: DecisionProvider,
  rawKey: string,
  options: CredentialOptions = {},
): Promise<SaveCredentialResult> {
  const env = options.env ?? process.env;
  const secretStore = options.secretStore ?? defaultSecretStore;
  const platform = options.platform ?? process.platform;
  const filePath = options.filePath ?? getCredentialsFilePath(undefined, { env, platform });
  const key = normalizeApiKey(rawKey);

  try {
    await secretStore.set({
      service: SECRET_SERVICE,
      name: decisionSecretAccount(provider),
      value: key,
    });
    await updateFallbackFile(filePath, platform, (data) => {
      if (!data.decisionApiKeys?.[provider]) return false;
      delete data.decisionApiKeys[provider];
      return true;
    }).catch(() => {});
    return { backend: "keychain" };
  } catch (err) {
    const reason = errorMessage(err);
    await updateFallbackFile(filePath, platform, (data) => {
      data.decisionApiKeys = { ...data.decisionApiKeys, [provider]: key };
      return true;
    });
    return {
      backend: "file",
      filePath,
      warning: `OS secret store unavailable (${reason}); saved ${provider} API key to ${filePath} with mode 0600.`,
    };
  }
}

export async function deleteDecisionApiKey(
  provider: DecisionProvider,
  options: CredentialOptions = {},
): Promise<DeleteCredentialResult> {
  const env = options.env ?? process.env;
  const secretStore = options.secretStore ?? defaultSecretStore;
  const platform = options.platform ?? process.platform;
  const filePath = options.filePath ?? getCredentialsFilePath(undefined, { env, platform });

  const warnings: string[] = [];
  let deletedFromKeychain = false;
  let deletedFromFile = false;

  try {
    deletedFromKeychain = await secretStore.delete({
      service: SECRET_SERVICE,
      name: decisionSecretAccount(provider),
    });
  } catch (err) {
    warnings.push(`Could not clear OS secret store: ${errorMessage(err)}`);
  }

  try {
    deletedFromFile = await updateFallbackFile(filePath, platform, (data) => {
      if (!data.decisionApiKeys?.[provider]) return false;
      delete data.decisionApiKeys[provider];
      return true;
    });
  } catch (err) {
    warnings.push(`Could not update credentials file at ${filePath}: ${errorMessage(err)}`);
  }

  const provEnvVar = decisionKeyEnvVar(provider);
  const genericSet = Boolean(env[DECISIONS_KEY_ENV_VAR]?.trim());
  const provSet = Boolean(env[provEnvVar]?.trim());
  const envStillSet = genericSet || provSet;

  if (genericSet) {
    warnings.push(`${DECISIONS_KEY_ENV_VAR} is still set in your environment and will continue to be used.`);
  }
  if (provSet) {
    warnings.push(`${provEnvVar} is still set in your environment and will continue to be used.`);
  }

  return {
    deletedFromKeychain,
    deletedFromFile,
    envStillSet,
    warnings,
  };
}

export async function loadCoordinatorToken(
  options: CredentialOptions = {},
): Promise<LoadedCredential | null> {
  const env = options.env ?? process.env;
  const secretStore = options.secretStore ?? defaultSecretStore;
  const platform = options.platform ?? process.platform;
  const filePath = options.filePath ?? getCredentialsFilePath(undefined, { env, platform });

  const envToken = env[COORDINATOR_TOKEN_ENV_VAR];
  if (envToken && envToken.trim().length > 0) {
    return {
      value: envToken.trim(),
      source: "env",
      envVar: COORDINATOR_TOKEN_ENV_VAR,
    };
  }

  let keychainError: string | undefined;
  try {
    const stored = await secretStore.get({
      service: SECRET_SERVICE,
      name: COORDINATOR_TOKEN_SECRET_ACCOUNT,
    });
    if (stored && stored.trim().length > 0) {
      return { value: stored.trim(), source: "keychain" };
    }
  } catch (err) {
    keychainError = errorMessage(err);
  }

  const fileData = await readFallbackFileData(filePath, platform);
  const fileToken = fileData?.data.coordinatorToken;
  if (fileToken) {
    return {
      value: fileToken.trim(),
      source: "file",
      filePath,
      fileMode: fileData.mode,
      keychainError,
    };
  }

  return null;
}

export async function saveCoordinatorToken(
  rawToken: string,
  options: CredentialOptions = {},
): Promise<SaveCredentialResult> {
  const env = options.env ?? process.env;
  const secretStore = options.secretStore ?? defaultSecretStore;
  const platform = options.platform ?? process.platform;
  const filePath = options.filePath ?? getCredentialsFilePath(undefined, { env, platform });
  const token = rawToken.trim();
  if (!token) {
    throw new CredentialError("Coordinator token cannot be empty.");
  }

  try {
    await secretStore.set({
      service: SECRET_SERVICE,
      name: COORDINATOR_TOKEN_SECRET_ACCOUNT,
      value: token,
    });
    await updateFallbackFile(filePath, platform, (data) => {
      if (!data.coordinatorToken) return false;
      delete data.coordinatorToken;
      return true;
    }).catch(() => {});
    return { backend: "keychain" };
  } catch (err) {
    const reason = errorMessage(err);
    await updateFallbackFile(filePath, platform, (data) => {
      data.coordinatorToken = token;
      return true;
    });
    return {
      backend: "file",
      filePath,
      warning: `OS secret store unavailable (${reason}); saved coordinator token to ${filePath} with mode 0600.`,
    };
  }
}

export async function deleteCoordinatorToken(
  options: CredentialOptions = {},
): Promise<DeleteCredentialResult> {
  const env = options.env ?? process.env;
  const secretStore = options.secretStore ?? defaultSecretStore;
  const platform = options.platform ?? process.platform;
  const filePath = options.filePath ?? getCredentialsFilePath(undefined, { env, platform });

  const warnings: string[] = [];
  let deletedFromKeychain = false;
  let deletedFromFile = false;

  try {
    deletedFromKeychain = await secretStore.delete({
      service: SECRET_SERVICE,
      name: COORDINATOR_TOKEN_SECRET_ACCOUNT,
    });
  } catch (err) {
    warnings.push(`Could not clear OS secret store: ${errorMessage(err)}`);
  }

  try {
    deletedFromFile = await updateFallbackFile(filePath, platform, (data) => {
      if (!data.coordinatorToken) return false;
      delete data.coordinatorToken;
      return true;
    });
  } catch (err) {
    warnings.push(`Could not update credentials file at ${filePath}: ${errorMessage(err)}`);
  }

  const envStillSet = Boolean(env[COORDINATOR_TOKEN_ENV_VAR]?.trim());
  if (envStillSet) {
    warnings.push(
      `${COORDINATOR_TOKEN_ENV_VAR} is still set in your environment and will continue to be used.`,
    );
  }

  return {
    deletedFromKeychain,
    deletedFromFile,
    envStillSet,
    warnings,
  };
}

export function generateDaemonToken(): string {
  return `ash_dm_${randomBytes(24).toString("base64url")}`;
}

export async function loadDaemonToken(
  options: CredentialOptions = {},
): Promise<LoadedCredential | null> {
  const env = options.env ?? process.env;
  const secretStore = options.secretStore ?? defaultSecretStore;
  const platform = options.platform ?? process.platform;
  const filePath = options.filePath ?? getCredentialsFilePath(undefined, { env, platform });

  const envToken = env[DAEMON_TOKEN_ENV_VAR];
  if (envToken && envToken.trim().length > 0) {
    return {
      value: envToken.trim(),
      source: "env",
      envVar: DAEMON_TOKEN_ENV_VAR,
    };
  }

  let keychainError: string | undefined;
  try {
    const stored = await secretStore.get({
      service: SECRET_SERVICE,
      name: DAEMON_TOKEN_SECRET_ACCOUNT,
    });
    if (stored && stored.trim().length > 0) {
      return { value: stored.trim(), source: "keychain" };
    }
  } catch (err) {
    keychainError = errorMessage(err);
  }

  const fileData = await readFallbackFileData(filePath, platform);
  const fileToken = fileData?.data.daemonToken;
  if (fileToken) {
    return {
      value: fileToken.trim(),
      source: "file",
      filePath,
      fileMode: fileData.mode,
      keychainError,
    };
  }

  return null;
}

export async function saveDaemonToken(
  rawToken: string,
  options: CredentialOptions = {},
): Promise<SaveCredentialResult> {
  const env = options.env ?? process.env;
  const secretStore = options.secretStore ?? defaultSecretStore;
  const platform = options.platform ?? process.platform;
  const filePath = options.filePath ?? getCredentialsFilePath(undefined, { env, platform });
  const token = rawToken.trim();
  if (!token) {
    throw new CredentialError("Daemon token cannot be empty.");
  }

  try {
    await secretStore.set({
      service: SECRET_SERVICE,
      name: DAEMON_TOKEN_SECRET_ACCOUNT,
      value: token,
    });
    await updateFallbackFile(filePath, platform, (data) => {
      if (!data.daemonToken) return false;
      delete data.daemonToken;
      return true;
    }).catch(() => {});
    return { backend: "keychain" };
  } catch (err) {
    const reason = errorMessage(err);
    await updateFallbackFile(filePath, platform, (data) => {
      data.daemonToken = token;
      return true;
    });
    return {
      backend: "file",
      filePath,
      warning: `OS secret store unavailable (${reason}); saved daemon token to ${filePath} with mode 0600.`,
    };
  }
}

export async function deleteDaemonToken(
  options: CredentialOptions = {},
): Promise<DeleteCredentialResult> {
  const env = options.env ?? process.env;
  const secretStore = options.secretStore ?? defaultSecretStore;
  const platform = options.platform ?? process.platform;
  const filePath = options.filePath ?? getCredentialsFilePath(undefined, { env, platform });

  const warnings: string[] = [];
  let deletedFromKeychain = false;
  let deletedFromFile = false;

  try {
    deletedFromKeychain = await secretStore.delete({
      service: SECRET_SERVICE,
      name: DAEMON_TOKEN_SECRET_ACCOUNT,
    });
  } catch (err) {
    warnings.push(`Could not clear OS secret store: ${errorMessage(err)}`);
  }

  try {
    deletedFromFile = await updateFallbackFile(filePath, platform, (data) => {
      if (!data.daemonToken) return false;
      delete data.daemonToken;
      return true;
    });
  } catch (err) {
    warnings.push(`Could not update credentials file at ${filePath}: ${errorMessage(err)}`);
  }

  const envStillSet = Boolean(env[DAEMON_TOKEN_ENV_VAR]?.trim());
  if (envStillSet) {
    warnings.push(
      `${DAEMON_TOKEN_ENV_VAR} is still set in your environment and will continue to be used.`,
    );
  }

  return {
    deletedFromKeychain,
    deletedFromFile,
    envStillSet,
    warnings,
  };
}

export interface EnsureDaemonTokenResult {
  token: string;
  created: boolean;
  source: CredentialSource;
  warning?: string;
}

export async function ensureDaemonToken(
  options: CredentialOptions & { rotate?: boolean } = {},
): Promise<EnsureDaemonTokenResult> {
  if (!options.rotate) {
    const existing = await loadDaemonToken(options);
    if (existing) {
      return { token: existing.value, created: false, source: existing.source };
    }
  }

  const token = generateDaemonToken();
  const saved = await saveDaemonToken(token, options);
  return {
    token,
    created: true,
    source: saved.backend === "keychain" ? "keychain" : "file",
    ...(saved.warning ? { warning: saved.warning } : {}),
  };
}

export function normalizeHorizonsCookie(raw: string): string {
  const value = normalizeCookie(raw);
  if (!value.includes("=") && !value.includes(";")) {
    return `sessionId=${value}`;
  }
  return value;
}

export async function loadHorizonsCookie(
  options: CredentialOptions = {},
): Promise<LoadedCredential | null> {
  const env = options.env ?? process.env;
  const secretStore = options.secretStore ?? defaultSecretStore;
  const platform = options.platform ?? process.platform;
  const filePath = options.filePath ?? getCredentialsFilePath(undefined, { env, platform });

  const envValue = env[HORIZONS_COOKIE_ENV_VAR];
  if (envValue && envValue.trim().length > 0) {
    return {
      value: normalizeHorizonsCookie(envValue),
      source: "env",
      envVar: HORIZONS_COOKIE_ENV_VAR,
    };
  }

  let keychainError: string | undefined;
  try {
    const stored = await secretStore.get({
      service: SECRET_SERVICE,
      name: HORIZONS_COOKIE_SECRET_ACCOUNT,
    });
    if (stored && stored.trim().length > 0) {
      return {
        value: normalizeHorizonsCookie(stored),
        source: "keychain",
      };
    }
  } catch (err) {
    keychainError = errorMessage(err);
  }

  const fileData = await readFallbackFileData(filePath, platform);
  if (fileData?.data.horizonsCookie) {
    return {
      value: normalizeHorizonsCookie(fileData.data.horizonsCookie),
      source: "file",
      filePath,
      fileMode: fileData.mode,
      keychainError,
    };
  }

  return null;
}

export async function saveHorizonsCookie(
  rawCookie: string,
  options: CredentialOptions = {},
): Promise<SaveCredentialResult> {
  const env = options.env ?? process.env;
  const secretStore = options.secretStore ?? defaultSecretStore;
  const platform = options.platform ?? process.platform;
  const filePath = options.filePath ?? getCredentialsFilePath(undefined, { env, platform });
  const cookie = normalizeHorizonsCookie(rawCookie);

  try {
    await secretStore.set({
      service: SECRET_SERVICE,
      name: HORIZONS_COOKIE_SECRET_ACCOUNT,
      value: cookie,
    });
    await updateFallbackFile(filePath, platform, (data) => {
      if (!data.horizonsCookie) return false;
      delete data.horizonsCookie;
      return true;
    }).catch(() => {});
    return { backend: "keychain" };
  } catch (err) {
    const reason = errorMessage(err);
    await updateFallbackFile(filePath, platform, (data) => {
      data.horizonsCookie = cookie;
      return true;
    });
    return {
      backend: "file",
      filePath,
      warning: `OS secret store unavailable (${reason}); saved Horizons cookie to ${filePath} with mode 0600.`,
    };
  }
}

export async function deleteHorizonsCookie(
  options: CredentialOptions = {},
): Promise<DeleteCredentialResult> {
  const env = options.env ?? process.env;
  const secretStore = options.secretStore ?? defaultSecretStore;
  const platform = options.platform ?? process.platform;
  const filePath = options.filePath ?? getCredentialsFilePath(undefined, { env, platform });

  const warnings: string[] = [];
  let deletedFromKeychain = false;
  let deletedFromFile = false;

  try {
    deletedFromKeychain = await secretStore.delete({
      service: SECRET_SERVICE,
      name: HORIZONS_COOKIE_SECRET_ACCOUNT,
    });
  } catch (err) {
    warnings.push(`Could not clear OS secret store: ${errorMessage(err)}`);
  }

  try {
    deletedFromFile = await updateFallbackFile(filePath, platform, (data) => {
      if (!data.horizonsCookie) return false;
      delete data.horizonsCookie;
      return true;
    });
  } catch (err) {
    warnings.push(`Could not update credentials file at ${filePath}: ${errorMessage(err)}`);
  }

  const envStillSet = Boolean(env[HORIZONS_COOKIE_ENV_VAR]?.trim());
  if (envStillSet) {
    warnings.push(
      `${HORIZONS_COOKIE_ENV_VAR} is still set in your environment and will continue to be used.`,
    );
  }

  return {
    deletedFromKeychain,
    deletedFromFile,
    envStillSet,
    warnings,
  };
}
