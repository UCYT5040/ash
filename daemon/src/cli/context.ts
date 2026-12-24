import { AriAdapter } from "../ari/adapter";
import {
  CREDENTIAL_ENV_VAR,
  loadAriCookie,
  type LoadedCredential,
} from "../config/credentials";
import { getConfigPath } from "../config/paths";
import { readConfig, resolveBaseUrl, type AshConfig } from "../config/store";
import { OutputWriter } from "./output";

export class AuthRequiredError extends Error {
  readonly code = "AUTH_REQUIRED";
  readonly exitCode = 3;

  constructor(
    message = `Not authenticated with Ari. Run \`ash login\` or set ${CREDENTIAL_ENV_VAR}.`,
  ) {
    super(message);
    this.name = "AuthRequiredError";
  }
}

export class UsageError extends Error {
  readonly code = "USAGE_ERROR";
  readonly exitCode = 2;

  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

export interface GlobalOptions {
  json?: boolean;
  baseUrl?: string;
  config?: string;
}

export interface CliContext {
  readonly output: OutputWriter;
  readonly options: GlobalOptions;
  getConfigPath(): string;
  loadConfig(): Promise<AshConfig>;
  getBaseUrl(): Promise<string>;
  loadCredential(): Promise<LoadedCredential | null>;
  getAriAdapter(): Promise<AriAdapter>;
}

export function createCliContext(options: GlobalOptions, userAgent?: string): CliContext {
  const output = new OutputWriter({ json: Boolean(options.json) });
  const configPath = getConfigPath(options.config);

  let configPromise: Promise<AshConfig> | undefined;
  let baseUrlPromise: Promise<string> | undefined;
  let credentialPromise: Promise<LoadedCredential | null> | undefined;
  let adapterPromise: Promise<AriAdapter> | undefined;

  const loadConfig = (): Promise<AshConfig> => {
    if (!configPromise) {
      configPromise = readConfig(configPath);
    }
    return configPromise;
  };

  const getBaseUrl = (): Promise<string> => {
    if (!baseUrlPromise) {
      baseUrlPromise = loadConfig().then((config) => resolveBaseUrl(config, options.baseUrl));
    }
    return baseUrlPromise;
  };

  const loadCredential = (): Promise<LoadedCredential | null> => {
    if (!credentialPromise) {
      credentialPromise = loadAriCookie();
    }
    return credentialPromise;
  };

  const getAriAdapter = (): Promise<AriAdapter> => {
    if (!adapterPromise) {
      adapterPromise = Promise.all([getBaseUrl(), loadCredential()]).then(([baseUrl, cred]) => {
        if (!cred) {
          throw new AuthRequiredError();
        }
        return new AriAdapter({
          baseUrl,
          cookie: cred.value,
          userAgent,
        });
      });
    }
    return adapterPromise;
  };

  return {
    output,
    options,
    getConfigPath: () => configPath,
    loadConfig,
    getBaseUrl,
    loadCredential,
    getAriAdapter,
  };
}
