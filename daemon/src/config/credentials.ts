import { randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { getCredentialsFilePath } from "./paths";

export const CREDENTIAL_ENV_VAR = "ARI_COOKIE";
export const SECRET_SERVICE = "ash";
export const SECRET_ACCOUNT = "ari-cookie";

const credentialsFileSchema = z.object({
  ariCookie: z.string().min(1),
});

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

async function readFallbackFile(
  filePath: string,
  platform: NodeJS.Platform,
): Promise<{ value: string; mode?: number } | null> {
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

  return {
    value: normalizeCookie(parsed.data.ariCookie),
    mode,
  };
}

async function writeFallbackFile(
  filePath: string,
  cookie: string,
  platform: NodeJS.Platform,
): Promise<void> {
  const dir = path.dirname(filePath);
  await mkdir(dir, { recursive: true, mode: platform === "win32" ? undefined : 0o700 });

  const tmpPath = path.join(dir, `.credentials.${randomBytes(6).toString("hex")}.tmp`);
  const content = `${JSON.stringify({ ariCookie: cookie }, null, 2)}\n`;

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

  const fileCred = await readFallbackFile(filePath, platform);
  if (fileCred) {
    return {
      value: fileCred.value,
      source: "file",
      filePath,
      fileMode: fileCred.mode,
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
    // Clean up any stale plaintext fallback file once the keychain holds the secret.
    await unlink(filePath).catch(() => {});
    return { backend: "keychain" };
  } catch (err) {
    const reason = errorMessage(err);
    await writeFallbackFile(filePath, cookie, platform);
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
    await unlink(filePath);
    deletedFromFile = true;
  } catch (err) {
    if (!isErrnoCode(err, "ENOENT")) {
      warnings.push(`Could not remove credentials file at ${filePath}: ${errorMessage(err)}`);
    }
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
