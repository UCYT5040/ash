import { createSqliteAcpStore, type AcpStore } from "../acp/store";
import { AriAdapter } from "../ari/adapter";
import { createSqliteAuditStore } from "../audit/sqlite-store";
import type { AuditStore } from "../audit/types";
import { createSqliteBrowserScriptStore, type BrowserScriptStore } from "../runner/browser-scripts";
import { createSqliteDemoStore, type DemoStore } from "../runner/demo-store";
import {
  CREDENTIAL_ENV_VAR,
  decisionKeyEnvVar,
  DECISIONS_KEY_ENV_VAR,
  loadAriCookie,
  loadCoordinatorToken,
  loadDecisionApiKey,
  type LoadedCredential,
} from "../config/credentials";
import { getConfigPath } from "../config/paths";
import {
  readConfig,
  resolveBaseUrl,
  resolveCoordinatorConfig,
  resolveDecisionsConfig,
  type AshConfig,
  type ResolvedCoordinatorConfig,
  type ResolvedDecisionsConfig,
} from "../config/store";
import { CoordinatorClient } from "../coordinator/client";
import { createDecisionClient } from "../decisions/client";
import type { DecisionClient } from "../decisions/types";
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

export interface DecisionClientResolution {
  client: DecisionClient | null;
  reason?: string;
  config?: ResolvedDecisionsConfig;
  credential?: LoadedCredential;
}

export interface CoordinatorClientResolution {
  client: CoordinatorClient | null;
  config?: ResolvedCoordinatorConfig;
  credential?: LoadedCredential;
  reason?: string;
}

export interface CliContext {
  readonly output: OutputWriter;
  readonly options: GlobalOptions;
  getConfigPath(): string;
  loadConfig(): Promise<AshConfig>;
  getBaseUrl(): Promise<string>;
  loadCredential(): Promise<LoadedCredential | null>;
  getAriAdapter(): Promise<AriAdapter>;
  getDecisionClient(): Promise<DecisionClientResolution>;
  getCoordinatorClient(): Promise<CoordinatorClientResolution>;
  openAuditStore(): AuditStore;
  openDemoStore(): DemoStore;
  openBrowserScriptStore(): BrowserScriptStore;
  openAcpStore(): AcpStore;
}

export function createCliContext(options: GlobalOptions, userAgent?: string): CliContext {
  const output = new OutputWriter({ json: Boolean(options.json) });
  const configPath = getConfigPath(options.config);

  let configPromise: Promise<AshConfig> | undefined;
  let baseUrlPromise: Promise<string> | undefined;
  let credentialPromise: Promise<LoadedCredential | null> | undefined;
  let adapterPromise: Promise<AriAdapter> | undefined;
  let decisionPromise: Promise<DecisionClientResolution> | undefined;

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

  const getDecisionClient = (): Promise<DecisionClientResolution> => {
    if (!decisionPromise) {
      decisionPromise = loadConfig().then(async (config) => {
        const resolved = resolveDecisionsConfig(config);
        if (!resolved) {
          return {
            client: null,
            reason:
              "Skipped: no decision provider configured (run `ash decisions login` to choose jev or gemini).",
          };
        }

        const credential = await loadDecisionApiKey(resolved.provider);
        if (!credential) {
          const provEnv = decisionKeyEnvVar(resolved.provider);
          return {
            client: null,
            config: resolved,
            reason: `Skipped: no API key found for "${resolved.provider}" (run \`ash decisions login\` or set ${DECISIONS_KEY_ENV_VAR} / ${provEnv}).`,
          };
        }

        return {
          client: createDecisionClient({
            provider: resolved.provider,
            endpoint: resolved.endpoint,
            model: resolved.model,
            apiKey: credential.value,
          }),
          config: resolved,
          credential,
        };
      });
    }
    return decisionPromise;
  };

  const getCoordinatorClient = async (): Promise<CoordinatorClientResolution> => {
    const config = await loadConfig();
    const resolved = resolveCoordinatorConfig(config);
    if (!resolved) {
      return {
        client: null,
        reason: "Coordinator is not configured (run `ash coordinator login`).",
      };
    }
    const credential = await loadCoordinatorToken();
    if (!credential) {
      return {
        client: null,
        config: resolved,
        reason: "Coordinator token is not set (run `ash coordinator login` or set ASH_COORDINATOR_TOKEN).",
      };
    }
    return {
      client: new CoordinatorClient({ baseUrl: resolved.url, token: credential.value }),
      config: resolved,
      credential,
    };
  };

  return {
    output,
    options,
    getConfigPath: () => configPath,
    loadConfig,
    getBaseUrl,
    loadCredential,
    getAriAdapter,
    getDecisionClient,
    getCoordinatorClient,
    openAuditStore: () => createSqliteAuditStore(),
    openDemoStore: () => createSqliteDemoStore(),
    openBrowserScriptStore: () => createSqliteBrowserScriptStore(),
    openAcpStore: () => createSqliteAcpStore(),
  };
}
