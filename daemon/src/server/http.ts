import path from "node:path";
import {
  AnalyzeEditsRequestSchema,
  ariDecisionDraftSchema,
  LearningTrainRequestSchema,
} from "@ash/shared";
import { z } from "zod";
import { createSqliteAcpStore } from "../acp/store";
import { probeAcpAvailableCommands } from "../acp/triage";
import {
  detectAcpProviders,
  listProviderModels,
} from "../acp/providers";
import { AriAdapter, AriAuthError, AriHttpError } from "../ari/adapter";
import { createSqliteAuditStore } from "../audit/sqlite-store";
import { ensureRepoCloned } from "../checks/repo";
import { collectDoctorReport } from "../cli/commands/doctor";
import { createCliContext } from "../cli/context";
import {
  CredentialError,
  deleteAriCookie,
  deleteCoordinatorToken,
  deleteDecisionApiKey,
  deleteHorizonsCookie,
  loadAriCookie,
  loadCoordinatorToken,
  loadDecisionApiKey,
  loadHorizonsCookie,
  normalizeCookie,
  normalizeHorizonsCookie,
  saveAriCookie,
  saveCoordinatorToken,
  saveDecisionApiKey,
  saveHorizonsCookie,
  type CredentialOptions,
  type LoadedCredential,
} from "../config/credentials";
import {
  acpProviderSchema,
  backgroundModeSchema,
  decisionProviderSchema,
  normalizeBaseUrl,
  readConfig,
  resolveAcpConfig,
  resolveBaseUrl,
  resolveCoordinatorConfig,
  resolveDaemonConfig,
  resolveDecisionsConfig,
  resolveHorizonsBaseUrl,
  resolveRunnerConfig,
  runnerBackendSchema,
  writeConfig,
  type AshConfig,
} from "../config/store";
import { CoordinatorClient } from "../coordinator/client";
import { HorizonsAdapter } from "../horizons/adapter";
import { detectBottlesCli, listBottlesDetailed } from "../runner/bottles";
import { createSqliteBrowserScriptStore } from "../runner/browser-scripts";
import { DemoLauncher } from "../runner/demo-launcher";
import { createSqliteDemoStore } from "../runner/demo-store";
import { detectDemoRecipe } from "../runner/detect-recipe";
import { detectEnvironment } from "../runner/platform";
import { resolveBottlesRunner, resolveCommandRunner } from "../runner/resolve";
import { CoordinatorBridge } from "./bridge";
import { DaemonJobManager } from "./jobs";
import {
  generateDaemonId,
  resolveCorsHeaders,
  verifyDaemonBearerToken,
} from "./pairing";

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

const configPatchSchema = z.object({
  ariBaseUrl: httpUrlSchema.nullable().optional(),
  horizonsBaseUrl: httpUrlSchema.nullable().optional(),
  defaultProgram: z.string().min(1).nullable().optional(),
  decisions: z
    .object({
      provider: decisionProviderSchema.nullable().optional(),
      endpoint: httpUrlSchema.nullable().optional(),
      model: z.string().min(1).nullable().optional(),
    })
    .nullable()
    .optional(),
  runner: z
    .object({
      backend: runnerBackendSchema.nullable().optional(),
      defaultImage: z.string().min(1).nullable().optional(),
      memoryLimit: z.string().min(1).nullable().optional(),
      cpuLimit: z.number().positive().nullable().optional(),
      pidsLimit: z.number().int().positive().nullable().optional(),
      terminal: z.string().min(1).nullable().optional(),
      browser: z.enum(["default", "chromium"]).nullable().optional(),
      chromiumPath: z.string().min(1).nullable().optional(),
      bottleName: z.string().min(1).nullable().optional(),
    })
    .nullable()
    .optional(),
  acp: z
    .object({
      provider: acpProviderSchema.nullable().optional(),
      model: z.string().min(1).nullable().optional(),
    })
    .nullable()
    .optional(),
  coordinator: z
    .object({
      url: httpUrlSchema.nullable().optional(),
      daemonId: z.string().min(1).nullable().optional(),
      reviewerId: z.string().min(1).nullable().optional(),
    })
    .nullable()
    .optional(),
  daemon: z
    .object({
      port: z.number().int().min(1024).max(65535).nullable().optional(),
      allowedOrigins: z.array(httpUrlSchema).nullable().optional(),
      enrolledPrograms: z.array(z.string().min(1)).nullable().optional(),
      backgroundTriageConcurrency: z.number().int().min(0).max(8).nullable().optional(),
      backgroundMode: backgroundModeSchema.nullable().optional(),
    })
    .nullable()
    .optional(),
});

const ariSecretSchema = z.object({
  cookie: z.string().min(1),
  verify: z.boolean().optional(),
});

const horizonsSecretSchema = z.object({
  cookie: z.string().min(1),
  baseUrl: httpUrlSchema.optional(),
  verify: z.boolean().optional(),
});

const decisionsSecretSchema = z.object({
  provider: decisionProviderSchema,
  apiKey: z.string().min(1),
});

const coordinatorSecretSchema = z.object({
  token: z.string().min(1),
  url: httpUrlSchema.optional(),
  reviewerId: z.string().min(1).optional(),
  daemonId: z.string().min(1).optional(),
  verify: z.boolean().optional(),
});

const demoStartSchema = z.object({
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  launchMode: z.enum(["browser", "terminal", "gui", "none"]).optional(),
  url: z.string().url().optional(),
  command: z.string().min(1).optional(),
  cwd: z.string().min(1).optional(),
  image: z.string().min(1).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  sandbox: runnerBackendSchema.optional(),
  bottleName: z.string().min(1).optional(),
  browser: z.enum(["default", "chromium"]).optional(),
  network: z.enum(["none", "bridge"]).optional(),
  isCli: z.boolean().optional(),
  clipboardOnly: z.boolean().optional(),
  needsSudo: z.boolean().optional(),
});

const demoStopSchema = z.object({
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
});

const checkRunSchema = z.object({
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  noCache: z.boolean().optional(),
});

const triageRunSchema = z.object({
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  takeover: z.boolean().optional(),
  fresh: z.boolean().optional(),
  noCache: z.boolean().optional(),
  forceAcp: z.boolean().optional(),
  feedbackPrompt: z.string().min(1).max(20_000).optional(),
});

const acpChatSchema = z.object({
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  message: z.string().min(1).max(20_000),
  fresh: z.boolean().optional(),
  takeover: z.boolean().optional(),
});

const acpCommandsProbeSchema = z.object({
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
});

const ariDraftSaveSchema = z.object({
  programSlug: z.string().min(1),
  projectId: z.string().min(1),
  draft: ariDecisionDraftSchema,
});

const cacheClearSchema = z.object({
  programSlug: z.string().min(1).optional(),
  projectId: z.string().min(1).optional(),
});

function secretSummary(cred: LoadedCredential | null) {
  return {
    configured: Boolean(cred),
    source: cred?.source ?? null,
  };
}

function applyConfigPatch(current: AshConfig, patch: z.infer<typeof configPatchSchema>): AshConfig {
  const next: AshConfig = structuredClone(current);

  if (patch.ariBaseUrl !== undefined) {
    if (patch.ariBaseUrl === null) delete next.ariBaseUrl;
    else next.ariBaseUrl = normalizeBaseUrl(patch.ariBaseUrl);
  }
  if (patch.horizonsBaseUrl !== undefined) {
    if (patch.horizonsBaseUrl === null) delete next.horizonsBaseUrl;
    else next.horizonsBaseUrl = normalizeBaseUrl(patch.horizonsBaseUrl);
  }
  if (patch.defaultProgram !== undefined) {
    if (patch.defaultProgram === null) delete next.defaultProgram;
    else next.defaultProgram = patch.defaultProgram.trim();
  }
  if (patch.decisions !== undefined) {
    if (patch.decisions === null) {
      delete next.decisions;
    } else {
      const merged = { ...next.decisions };
      if (patch.decisions.provider !== undefined) {
        if (patch.decisions.provider === null) delete merged.provider;
        else merged.provider = patch.decisions.provider;
      }
      if (patch.decisions.endpoint !== undefined) {
        if (patch.decisions.endpoint === null) delete merged.endpoint;
        else merged.endpoint = patch.decisions.endpoint;
      }
      if (patch.decisions.model !== undefined) {
        if (patch.decisions.model === null) delete merged.model;
        else merged.model = patch.decisions.model;
      }
      if (Object.keys(merged).length === 0) delete next.decisions;
      else next.decisions = merged;
    }
  }
  if (patch.runner !== undefined) {
    if (patch.runner === null) {
      delete next.runner;
    } else {
      const merged = { ...next.runner };
      for (const [k, v] of Object.entries(patch.runner)) {
        if (v === undefined) continue;
        if (v === null) {
          delete (merged as Record<string, unknown>)[k];
        } else {
          (merged as Record<string, unknown>)[k] = v;
        }
      }
      if (Object.keys(merged).length === 0) delete next.runner;
      else next.runner = merged;
    }
  }
  if (patch.acp !== undefined) {
    if (patch.acp === null) {
      delete next.acp;
    } else {
      const merged = { ...next.acp };
      if (patch.acp.provider !== undefined) {
        if (patch.acp.provider === null) delete merged.provider;
        else merged.provider = patch.acp.provider;
      }
      if (patch.acp.model !== undefined) {
        if (patch.acp.model === null) delete merged.model;
        else merged.model = patch.acp.model;
      }
      if (Object.keys(merged).length === 0) delete next.acp;
      else next.acp = merged;
    }
  }
  if (patch.coordinator !== undefined) {
    if (patch.coordinator === null) {
      delete next.coordinator;
    } else {
      const merged = { ...next.coordinator };
      if (patch.coordinator.url !== undefined) {
        if (patch.coordinator.url === null) delete merged.url;
        else merged.url = normalizeBaseUrl(patch.coordinator.url);
      }
      if (patch.coordinator.daemonId !== undefined) {
        if (patch.coordinator.daemonId === null) delete merged.daemonId;
        else merged.daemonId = patch.coordinator.daemonId;
      }
      if (patch.coordinator.reviewerId !== undefined) {
        if (patch.coordinator.reviewerId === null) delete merged.reviewerId;
        else merged.reviewerId = patch.coordinator.reviewerId;
      }
      if (Object.keys(merged).length === 0) delete next.coordinator;
      else next.coordinator = merged;
    }
  }
  if (patch.daemon !== undefined) {
    if (patch.daemon === null) {
      delete next.daemon;
    } else {
      const merged = { ...next.daemon };
      if (patch.daemon.port !== undefined) {
        if (patch.daemon.port === null) delete merged.port;
        else merged.port = patch.daemon.port;
      }
      if (patch.daemon.allowedOrigins !== undefined) {
        if (patch.daemon.allowedOrigins === null) delete merged.allowedOrigins;
        else merged.allowedOrigins = [...new Set(patch.daemon.allowedOrigins)];
      }
      if (patch.daemon.enrolledPrograms !== undefined) {
        if (patch.daemon.enrolledPrograms === null) delete merged.enrolledPrograms;
        else {
          merged.enrolledPrograms = [
            ...new Set(patch.daemon.enrolledPrograms.map((p) => p.trim()).filter(Boolean)),
          ];
        }
      }
      if (patch.daemon.backgroundTriageConcurrency !== undefined) {
        if (patch.daemon.backgroundTriageConcurrency === null) {
          delete merged.backgroundTriageConcurrency;
        } else {
          merged.backgroundTriageConcurrency = patch.daemon.backgroundTriageConcurrency;
        }
      }
      if (patch.daemon.backgroundMode !== undefined) {
        if (patch.daemon.backgroundMode === null) {
          delete merged.backgroundMode;
        } else {
          merged.backgroundMode = patch.daemon.backgroundMode;
        }
      }
      if (Object.keys(merged).length === 0) delete next.daemon;
      else next.daemon = merged;
    }
  }

  return next;
}

export interface DaemonServerOptions {
  configPath: string;
  token: string;
  version: string;
  port?: number;
  enableBackground?: boolean;
  credentialOptions?: CredentialOptions;
  bridgeFetchImpl?: typeof fetch;
}

export interface DaemonServerHandle {
  readonly port: number;
  readonly url: string;
  readonly bridge: CoordinatorBridge;
  readonly jobs: DaemonJobManager;
  stop(): Promise<void>;
}

export async function createDaemonServer(
  options: DaemonServerOptions,
): Promise<DaemonServerHandle> {
  const subscribers = new Set<(chunk: string) => void>();
  const broadcast = (event: string, data: unknown) => {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const send of subscribers) {
      try {
        send(chunk);
      } catch {
        subscribers.delete(send);
      }
    }
  };

  const bridge = new CoordinatorBridge({
    configPath: options.configPath,
    version: options.version,
    credentialOptions: options.credentialOptions,
    fetchImpl: options.bridgeFetchImpl,
    onStatusChange(status) {
      broadcast("coordinator", status);
    },
    onEvent(event) {
      broadcast("coordinator.event", event);
    },
  });

  const jobs = new DaemonJobManager({
    configPath: options.configPath,
    bridge,
    credentialOptions: options.credentialOptions,
    onJobUpdate(job) {
      broadcast("job", job);
    },
    onAcpStream(ev) {
      broadcast("acp", ev);
    },
  });

  const initialConfig = await readConfig(options.configPath);
  const initialDaemonCfg = resolveDaemonConfig(initialConfig);
  const listenPort = options.port !== undefined ? options.port : initialDaemonCfg.port;

  const getSecretsSummary = async () => {
    const [ari, horizons, decisionsJev, decisionsGemini, coordinator] = await Promise.all([
      loadAriCookie(options.credentialOptions),
      loadHorizonsCookie(options.credentialOptions),
      loadDecisionApiKey("jev", options.credentialOptions),
      loadDecisionApiKey("gemini", options.credentialOptions),
      loadCoordinatorToken(options.credentialOptions),
    ]);
    return {
      ari: secretSummary(ari),
      horizons: secretSummary(horizons),
      decisionsJev: secretSummary(decisionsJev),
      decisionsGemini: secretSummary(decisionsGemini),
      coordinator: secretSummary(coordinator),
    };
  };

  const getConfigPayload = async () => {
    const config = await readConfig(options.configPath);
    return {
      config,
      resolved: {
        ariBaseUrl: resolveBaseUrl(config),
        horizonsBaseUrl: resolveHorizonsBaseUrl(config),
        decisions: resolveDecisionsConfig(config),
        runner: resolveRunnerConfig(config),
        acp: resolveAcpConfig(config),
        coordinator: resolveCoordinatorConfig(config),
        daemon: resolveDaemonConfig(config),
      },
      secrets: await getSecretsSummary(),
    };
  };

  const parseJson = async <T>(
    request: Request,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  ): Promise<{ ok: true; data: T } | { ok: false; response: Response }> => {
    let raw: unknown;
    try {
      raw = await request.json();
    } catch {
      return {
        ok: false,
        response: Response.json({ error: "Invalid JSON body." }, { status: 400 }),
      };
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      return {
        ok: false,
        response: Response.json(
          {
            error: "Validation failed.",
            issues: parsed.error.issues.map((i) => ({
              path: i.path.join("."),
              message: i.message,
            })),
          },
          { status: 400 },
        ),
      };
    }
    return { ok: true, data: parsed.data };
  };

  const withCors = (response: Response, cors: Record<string, string>): Response => {
    if (Object.keys(cors).length === 0) return response;
    const headers = new Headers(response.headers);
    for (const [k, v] of Object.entries(cors)) {
      headers.set(k, v);
    }
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  };

  let boundPort = listenPort;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: listenPort,
    // Keep long-lived SSE connections (/api/events) open past Bun's 10s default idle timeout.
    idleTimeout: 0,
    async fetch(request): Promise<Response> {
      const url = new URL(request.url);
      const pathname = url.pathname;
      const config = await readConfig(options.configPath);
      const daemonCfg = resolveDaemonConfig(config);
      const cors = resolveCorsHeaders(request, daemonCfg.allowedOrigins, true);

      if (request.method === "OPTIONS") {
        if (Object.keys(cors).length === 0 && request.headers.get("origin")) {
          return new Response(null, { status: 403 });
        }
        return new Response(null, { status: 204, headers: cors });
      }

      const json = (data: unknown, status = 200) =>
        withCors(Response.json(data, { status }), cors);

      // Public liveness probe (no secrets returned).
      if (request.method === "GET" && pathname === "/health") {
        const bridgeStatus = bridge.getStatus();
        return json({
          ok: true,
          version: options.version,
          daemonId: config.coordinator?.daemonId ?? null,
          port: boundPort,
          coordinatorConnected: bridgeStatus.connected,
        });
      }

      // All /api/* endpoints require the local daemon bearer token.
      if (!verifyDaemonBearerToken(request, options.token)) {
        return json({ error: "Invalid or missing daemon bearer token." }, 401);
      }

      try {
        // --- Status & Doctor ---
        if (request.method === "GET" && pathname === "/api/status") {
          const demoStore = createSqliteDemoStore();
          let activeDemos = 0;
          try {
            activeDemos = demoStore
              .list()
              .filter((d) => d.state.status === "running" || d.state.status === "preparing").length;
          } finally {
            demoStore.close();
          }

          return json({
            daemonId: config.coordinator?.daemonId ?? null,
            version: options.version,
            platform: process.platform,
            port: boundPort,
            coordinator: bridge.getStatus(),
            backgroundTriage: {
              enabled: Boolean(options.enableBackground),
              mode: daemonCfg.backgroundMode,
              enrolledPrograms: daemonCfg.enrolledPrograms,
              concurrency: daemonCfg.backgroundTriageConcurrency,
              activeBackground: jobs.getActiveCount("background"),
              totalJobs: jobs.listJobs().length,
            },
            activeDemos,
            ...(await getConfigPayload()),
          });
        }

        if (request.method === "GET" && pathname === "/api/doctor") {
          const ctx = createCliContext(
            { config: options.configPath, json: true },
            `ash-daemon/${options.version}`,
          );
          const report = await collectDoctorReport(ctx);
          return json(report);
        }

        // --- Capabilities ---
        if (request.method === "GET" && pathname === "/api/capabilities/acp") {
          const providers = detectAcpProviders();
          const modelsFor = url.searchParams.get("models")?.trim();
          let models: string[] | undefined;
          if (modelsFor) {
            const parsed = acpProviderSchema.safeParse(modelsFor);
            if (!parsed.success) {
              return json({ error: `Unknown ACP provider "${modelsFor}".` }, 400);
            }
            models = await listProviderModels(parsed.data);
          }
          return json({
            providers,
            configured: resolveAcpConfig(config),
            ...(models !== undefined ? { models } : {}),
          });
        }

        if (request.method === "GET" && pathname === "/api/capabilities/bottles") {
          const cli = await detectBottlesCli();
          const bottles = cli ? await listBottlesDetailed(cli) : [];
          return json({
            cli,
            bottles,
            configuredBottle: config.runner?.bottleName ?? null,
          });
        }

        if (request.method === "GET" && pathname === "/api/ari/programs") {
          const ariCred = await loadAriCookie(options.credentialOptions);
          if (!ariCred) {
            return json({ error: "Ari session cookie is not configured." }, 400);
          }
          const adapter = new AriAdapter({
            baseUrl: resolveBaseUrl(config),
            cookie: ariCred.value,
          });
          const programs = await adapter.listPrograms();
          return json({
            programs,
            enrolledPrograms: daemonCfg.enrolledPrograms,
          });
        }

        if (request.method === "GET" && pathname === "/api/ari/queue") {
          const program = url.searchParams.get("program")?.trim();
          if (!program) {
            return json({ error: "Missing required query parameter: program" }, 400);
          }

          const rawPage = url.searchParams.get("page");
          let page = 1;
          if (rawPage !== null && rawPage.trim() !== "") {
            if (!/^\d+$/.test(rawPage.trim())) {
              return json({ error: "Query parameter 'page' must be a positive integer." }, 400);
            }
            page = Number.parseInt(rawPage.trim(), 10);
            if (page < 1) {
              return json({ error: "Query parameter 'page' must be a positive integer." }, 400);
            }
          }

          const rawSort = url.searchParams.get("sort")?.trim();
          let sort: "oldest" | "hours" = "oldest";
          if (rawSort) {
            if (rawSort !== "oldest" && rawSort !== "hours") {
              return json({ error: "Query parameter 'sort' must be 'oldest' or 'hours'." }, 400);
            }
            sort = rawSort;
          }

          const rawTrack = url.searchParams.get("track")?.trim();
          let track: "software" | "hardware" | undefined;
          if (rawTrack) {
            if (rawTrack !== "software" && rawTrack !== "hardware") {
              return json(
                { error: "Query parameter 'track' must be 'software' or 'hardware'." },
                400,
              );
            }
            track = rawTrack;
          }

          const ariCred = await loadAriCookie(options.credentialOptions);
          if (!ariCred) {
            return json({ error: "Ari session cookie is not configured." }, 400);
          }

          const ariBaseUrl = resolveBaseUrl(config);
          const adapter = new AriAdapter({
            baseUrl: ariBaseUrl,
            cookie: ariCred.value,
          });
          const queue = await adapter.getQueue(program, {
            page,
            sort,
            ...(track ? { track } : {}),
          });
          return json({
            program,
            ariBaseUrl,
            queue,
          });
        }

        if (request.method === "GET" && pathname === "/api/ari/project") {
          const program = url.searchParams.get("program")?.trim();
          const projectId = url.searchParams.get("id")?.trim();
          if (!program || !projectId) {
            return json({ error: "Missing required query parameters: program and id" }, 400);
          }

          const ariCred = await loadAriCookie(options.credentialOptions);
          if (!ariCred) {
            return json({ error: "Ari session cookie is not configured." }, 400);
          }

          const ariBaseUrl = resolveBaseUrl(config);
          const adapter = new AriAdapter({
            baseUrl: ariBaseUrl,
            cookie: ariCred.value,
          });
          const project = await adapter.getProject(program, projectId);

          const auditStore = createSqliteAuditStore();
          const acpStore = createSqliteAcpStore();
          try {
            const localAudit =
              auditStore.getLatest(program, projectId, { includePartial: true })?.bundle ?? null;
            const localRecommendation = acpStore.getLatestRecommendation(program, projectId);
            const demoRecipe =
              acpStore.getDemoRecipe(program, projectId) ?? localAudit?.demoRecipe ?? null;
            const latestSession = acpStore.getLatestSession(program, projectId);
            const acpChecks = latestSession
              ? acpStore.getAcpCheckResults(latestSession.sessionId)
              : [];

            return json({
              program,
              projectId,
              ariBaseUrl,
              project,
              localAudit,
              localRecommendation,
              demoRecipe,
              acpChecks,
            });
          } finally {
            auditStore.close();
            acpStore.close();
          }
        }

        if (request.method === "GET" && pathname === "/api/ari/readme") {
          const program = url.searchParams.get("program")?.trim();
          const projectId = url.searchParams.get("id")?.trim();
          if (!program || !projectId) {
            return json({ error: "Missing required query parameters: program and id" }, 400);
          }

          const ariCred = await loadAriCookie(options.credentialOptions);
          if (!ariCred) {
            return json({ error: "Ari session cookie is not configured." }, 400);
          }

          const adapter = new AriAdapter({
            baseUrl: resolveBaseUrl(config),
            cookie: ariCred.value,
          });
          const readme = await adapter.getReadme(program, projectId);
          return json({
            program,
            projectId,
            readme,
          });
        }

        if (request.method === "POST" && pathname === "/api/ari/draft") {
          const bodyRes = await parseJson(request, ariDraftSaveSchema);
          if (!bodyRes.ok) return withCors(bodyRes.response, cors);

          const ariCred = await loadAriCookie(options.credentialOptions);
          if (!ariCred) {
            return json({ error: "Ari session cookie is not configured." }, 400);
          }

          const adapter = new AriAdapter({
            baseUrl: resolveBaseUrl(config),
            cookie: ariCred.value,
          });
          try {
            await adapter.saveDraft(
              bodyRes.data.programSlug,
              bodyRes.data.projectId,
              bodyRes.data.draft,
            );
          } catch (err) {
            if (err instanceof AriAuthError) {
              return json({ error: err.message }, 401);
            }
            if (err instanceof AriHttpError) {
              return json({ error: err.message }, err.status);
            }
            throw err;
          }
          const ariUrl = `${adapter.baseUrl}/p/${encodeURIComponent(bodyRes.data.programSlug)}/review/${encodeURIComponent(bodyRes.data.projectId)}`;
          return json({ ok: true, ariUrl });
        }

        // --- Config ---
        if (request.method === "GET" && pathname === "/api/config") {
          return json(await getConfigPayload());
        }

        if (request.method === "PATCH" && pathname === "/api/config") {
          const bodyRes = await parseJson(request, configPatchSchema);
          if (!bodyRes.ok) return withCors(bodyRes.response, cors);

          const nextConfig = applyConfigPatch(config, bodyRes.data);
          await writeConfig(nextConfig, options.configPath);
          await bridge.reload();
          jobs.notifyConfigChanged();
          const payload = await getConfigPayload();
          broadcast("config", payload);
          return json(payload);
        }

        // --- Secrets ---
        if (request.method === "PUT" && pathname === "/api/secrets/ari") {
          const bodyRes = await parseJson(request, ariSecretSchema);
          if (!bodyRes.ok) return withCors(bodyRes.response, cors);

          let normalizedCookie: string;
          try {
            normalizedCookie = normalizeCookie(bodyRes.data.cookie);
          } catch (err) {
            return json(
              { error: err instanceof CredentialError ? err.message : "Invalid Ari cookie." },
              400,
            );
          }

          if (bodyRes.data.verify !== false) {
            const adapter = new AriAdapter({
              baseUrl: resolveBaseUrl(config),
              cookie: normalizedCookie,
            });
            await adapter.verifySession();
          }
          const saved = await saveAriCookie(normalizedCookie, options.credentialOptions);
          broadcast("config", await getConfigPayload());
          return json({ ok: true, backend: saved.backend, warning: saved.warning ?? null });
        }

        if (request.method === "DELETE" && pathname === "/api/secrets/ari") {
          const res = await deleteAriCookie(options.credentialOptions);
          broadcast("config", await getConfigPayload());
          return json({ ok: true, ...res });
        }

        if (request.method === "PUT" && pathname === "/api/secrets/horizons") {
          const bodyRes = await parseJson(request, horizonsSecretSchema);
          if (!bodyRes.ok) return withCors(bodyRes.response, cors);

          let normalizedCookie: string;
          try {
            normalizedCookie = normalizeHorizonsCookie(bodyRes.data.cookie);
          } catch (err) {
            return json(
              { error: err instanceof CredentialError ? err.message : "Invalid Horizons cookie." },
              400,
            );
          }

          const baseUrl = bodyRes.data.baseUrl
            ? normalizeBaseUrl(bodyRes.data.baseUrl)
            : resolveHorizonsBaseUrl(config);
          if (bodyRes.data.verify !== false) {
            const adapter = new HorizonsAdapter({
              baseUrl,
              cookie: normalizedCookie,
            });
            await adapter.verifySession();
          }
          const saved = await saveHorizonsCookie(normalizedCookie, options.credentialOptions);
          if (bodyRes.data.baseUrl) {
            const nextConfig = applyConfigPatch(config, { horizonsBaseUrl: baseUrl });
            await writeConfig(nextConfig, options.configPath);
          }
          broadcast("config", await getConfigPayload());
          return json({ ok: true, backend: saved.backend, warning: saved.warning ?? null });
        }

        if (request.method === "DELETE" && pathname === "/api/secrets/horizons") {
          const res = await deleteHorizonsCookie(options.credentialOptions);
          broadcast("config", await getConfigPayload());
          return json({ ok: true, ...res });
        }

        if (request.method === "POST" && pathname === "/api/learning/train") {
          const bodyRes = await parseJson(request, LearningTrainRequestSchema);
          if (!bodyRes.ok) return withCors(bodyRes.response, cors);
          const job = jobs.startLearningJob(bodyRes.data);
          return json({ ok: true, job }, 202);
        }

        if (request.method === "POST" && pathname === "/api/learning/analyze-edits") {
          const bodyRes = await parseJson(request, AnalyzeEditsRequestSchema);
          if (!bodyRes.ok) return withCors(bodyRes.response, cors);
          const job = jobs.startAnalyzeEditsJob(bodyRes.data);
          return json({ ok: true, job }, 202);
        }

        if (request.method === "PUT" && pathname === "/api/secrets/decisions") {
          const bodyRes = await parseJson(request, decisionsSecretSchema);
          if (!bodyRes.ok) return withCors(bodyRes.response, cors);

          const saved = await saveDecisionApiKey(
            bodyRes.data.provider,
            bodyRes.data.apiKey,
            options.credentialOptions,
          );
          broadcast("config", await getConfigPayload());
          return json({ ok: true, backend: saved.backend, warning: saved.warning ?? null });
        }

        if (request.method === "DELETE" && pathname.startsWith("/api/secrets/decisions/")) {
          const rawProv = pathname.slice("/api/secrets/decisions/".length);
          const parsed = decisionProviderSchema.safeParse(rawProv);
          if (!parsed.success) {
            return json({ error: `Invalid decisions provider "${rawProv}".` }, 400);
          }
          const res = await deleteDecisionApiKey(parsed.data, options.credentialOptions);
          broadcast("config", await getConfigPayload());
          return json({ ok: true, ...res });
        }

        if (request.method === "PUT" && pathname === "/api/secrets/coordinator") {
          const bodyRes = await parseJson(request, coordinatorSecretSchema);
          if (!bodyRes.ok) return withCors(bodyRes.response, cors);

          const urlValue = bodyRes.data.url ?? config.coordinator?.url;
          const reviewerId = bodyRes.data.reviewerId ?? config.coordinator?.reviewerId;
          const daemonId =
            bodyRes.data.daemonId ?? config.coordinator?.daemonId ?? generateDaemonId();

          if (bodyRes.data.verify !== false && urlValue && reviewerId) {
            const client = new CoordinatorClient({
              baseUrl: urlValue,
              token: bodyRes.data.token,
            });
            await client.register({
              daemonId,
              reviewerId,
              version: options.version,
              platform: process.platform,
              sandboxMode: config.runner?.backend === "host" ? "host" : "container",
              programs: daemonCfg.enrolledPrograms,
            });
          }

          const saved = await saveCoordinatorToken(
            bodyRes.data.token,
            options.credentialOptions,
          );
          if (urlValue || reviewerId || bodyRes.data.daemonId) {
            await writeConfig(
              {
                ...config,
                coordinator: {
                  ...config.coordinator,
                  daemonId,
                  ...(urlValue ? { url: normalizeBaseUrl(urlValue) } : {}),
                  ...(reviewerId ? { reviewerId } : {}),
                },
              },
              options.configPath,
            );
          }
          await bridge.reload();
          broadcast("config", await getConfigPayload());
          return json({ ok: true, backend: saved.backend, warning: saved.warning ?? null, daemonId });
        }

        if (request.method === "DELETE" && pathname === "/api/secrets/coordinator") {
          const res = await deleteCoordinatorToken(options.credentialOptions);
          const next = { ...config };
          delete next.coordinator;
          await writeConfig(next, options.configPath);
          await bridge.reload();
          broadcast("config", await getConfigPayload());
          return json({ ok: true, ...res });
        }

        // --- Demos ---
        if (request.method === "GET" && pathname === "/api/demos") {
          const demoStore = createSqliteDemoStore();
          try {
            return json({ demos: demoStore.list() });
          } finally {
            demoStore.close();
          }
        }

        if (request.method === "POST" && pathname === "/api/demos/start") {
          const bodyRes = await parseJson(request, demoStartSchema);
          if (!bodyRes.ok) return withCors(bodyRes.response, cors);

          const data = bodyRes.data;
          const runnerConfig = resolveRunnerConfig(config);
          let demoUrl = data.url;
          let cmd = data.command;
          let port = data.port;
          let launchMode = data.launchMode;
          let cwd = data.cwd?.trim() || undefined;
          let image = data.image?.trim() || undefined;
          let installCmd: string | undefined;
          let buildCmd: string | undefined;
          let fetchedProject: Awaited<ReturnType<AriAdapter["getProject"]>> | null = null;

          const loadProject = async () => {
            if (fetchedProject) return fetchedProject;
            const ariCred = await loadAriCookie(options.credentialOptions);
            if (!ariCred) return null;
            const adapter = new AriAdapter({
              baseUrl: resolveBaseUrl(config),
              cookie: ariCred.value,
            });
            fetchedProject = await adapter.getProject(data.programSlug, data.projectId);
            return fetchedProject;
          };

          const acpStore = createSqliteAcpStore();
          const auditStore = createSqliteAuditStore();
          let recipe = null;
          try {
            recipe =
              acpStore.getDemoRecipe(data.programSlug, data.projectId) ??
              auditStore.getLatest(data.programSlug, data.projectId, { includePartial: true })
                ?.bundle.demoRecipe ??
              null;
          } finally {
            acpStore.close();
            auditStore.close();
          }
          if (!recipe && !launchMode && !demoUrl && !cmd) {
            const project = await loadProject();
            if (project) {
              recipe = await detectDemoRecipe({ project });
            }
          }
          if (recipe) {
            demoUrl = demoUrl ?? recipe.url;
            cmd = cmd ?? recipe.startCmd;
            port = port ?? recipe.port;
            if (!cwd && recipe.cwd?.trim()) {
              cwd = recipe.cwd.trim();
            }
            if (!image && recipe.image?.trim()) {
              image = recipe.image.trim();
            }
            installCmd = recipe.installCmd?.trim() || undefined;
            buildCmd = recipe.buildCmd?.trim() || undefined;
            launchMode =
              launchMode ?? recipe.launchMode ?? (demoUrl ? "browser" : cmd ? "terminal" : "none");
          }
          launchMode = launchMode ?? (demoUrl ? "browser" : cmd ? "terminal" : "none");

          let runner;
          if (launchMode === "terminal" || launchMode === "gui") {
            if (!cwd || !path.isAbsolute(cwd)) {
              const project = await loadProject();
              if (project?.ship.repoUrl) {
                const repo = await ensureRepoCloned(project.ship.repoUrl, { fetch: false });
                if (cwd) {
                  const candidate = path.resolve(repo.path, cwd);
                  const rel = path.relative(repo.path, candidate);
                  if (rel.startsWith("..") || path.isAbsolute(rel)) {
                    return json({ error: `Recipe cwd "${cwd}" escapes the repository root.` }, 400);
                  }
                  cwd = candidate;
                } else {
                  cwd = repo.path;
                }
              }
            }

            const requested = data.sandbox ?? runnerConfig.backend;
            runner =
              requested === "bottles"
                ? await resolveBottlesRunner({
                    backendOverride: data.sandbox,
                    bottleNameOverride: data.bottleName,
                    runnerConfig,
                  })
                : resolveCommandRunner({ backendOverride: data.sandbox, runnerConfig });
          }

          const scriptStore = createSqliteBrowserScriptStore();
          const demoStore = createSqliteDemoStore();
          try {
            const browserScripts =
              launchMode === "browser"
                ? scriptStore.list(data.programSlug, data.projectId)
                : [];
            const launcher = new DemoLauncher(demoStore, {
              onProcessExit: ({ programSlug, projectId, pid, exitCode, stdoutTail, stderrTail }) => {
                const bgStore = createSqliteDemoStore();
                try {
                  const current = bgStore.get(programSlug, projectId);
                  if (!current || current.pid !== pid || current.state.status !== "running") {
                    return;
                  }
                  const detail = stderrTail || stdoutTail;
                  const updated = {
                    ...current,
                    pid: null,
                    containerName: null,
                    state: {
                      ...current.state,
                      status: (exitCode === 0 ? "stopped" : "error") as "stopped" | "error",
                      stoppedAt: new Date().toISOString(),
                      ...(exitCode !== 0
                        ? { error: detail || `Demo exited with code ${exitCode}.` }
                        : {}),
                    },
                  };
                  bgStore.upsert(updated);
                  broadcast("demo", updated);
                } finally {
                  bgStore.close();
                }
              },
            });
            const result = await launcher.startDemo({
              programSlug: data.programSlug,
              projectId: data.projectId,
              launchMode,
              url: demoUrl,
              command: cmd,
              installCmd,
              buildCmd,
              cwd,
              image,
              runner,
              network: data.network ?? (installCmd ? "bridge" : undefined),
              ports: port ? [port] : undefined,
              isCli: data.isCli,
              clipboardOnly: data.clipboardOnly,
              needsSudo: data.needsSudo,
              browserMode: data.browser ?? runnerConfig.browser,
              chromiumPath: runnerConfig.chromiumPath,
              browserScripts,
              bottleName: data.bottleName ?? runnerConfig.bottleName,
              env: detectEnvironment({ preferredTerminal: runnerConfig.terminal }),
            });
            broadcast("demo", result.record);
            return json({ ok: true, demo: result.record, note: result.note ?? null });
          } finally {
            scriptStore.close();
            demoStore.close();
          }
        }

        if (request.method === "POST" && pathname === "/api/demos/stop") {
          const bodyRes = await parseJson(request, demoStopSchema);
          if (!bodyRes.ok) return withCors(bodyRes.response, cors);

          const demoStore = createSqliteDemoStore();
          try {
            const launcher = new DemoLauncher(demoStore, {
              onProcessExit: ({ programSlug, projectId, pid, exitCode, stdoutTail, stderrTail }) => {
                const bgStore = createSqliteDemoStore();
                try {
                  const current = bgStore.get(programSlug, projectId);
                  if (!current || current.pid !== pid || current.state.status !== "running") {
                    return;
                  }
                  const detail = stderrTail || stdoutTail;
                  const updated = {
                    ...current,
                    pid: null,
                    containerName: null,
                    state: {
                      ...current.state,
                      status: (exitCode === 0 ? "stopped" : "error") as "stopped" | "error",
                      stoppedAt: new Date().toISOString(),
                      ...(exitCode !== 0
                        ? { error: detail || `Demo exited with code ${exitCode}.` }
                        : {}),
                    },
                  };
                  bgStore.upsert(updated);
                  broadcast("demo", updated);
                } finally {
                  bgStore.close();
                }
              },
            });
            const stopped = await launcher.stopDemo(
              bodyRes.data.programSlug,
              bodyRes.data.projectId,
            );
            broadcast("demo", stopped);
            return json({ ok: true, demo: stopped });
          } finally {
            demoStore.close();
          }
        }

        // --- Jobs: Checks & Triage ---
        if (request.method === "GET" && pathname === "/api/jobs") {
          return json({ jobs: jobs.listJobs() });
        }

        const cancelJobMatch = pathname.match(/^\/api\/jobs\/([^/]+)\/cancel$/);
        if (request.method === "POST" && cancelJobMatch && cancelJobMatch[1]) {
          const res = jobs.cancelJob(decodeURIComponent(cancelJobMatch[1]));
          if (!res.ok) {
            return json(
              { error: res.reason === "not_found" ? "Job not found." : "Job is not active.", job: res.job ?? null },
              res.reason === "not_found" ? 404 : 409,
            );
          }
          return json({ ok: true, job: res.job });
        }

        if (request.method === "POST" && pathname === "/api/cache/clear") {
          let rawBody: unknown = {};
          const text = await request.text();
          if (text.trim()) {
            try {
              rawBody = JSON.parse(text);
            } catch {
              return json({ error: "Invalid JSON body." }, 400);
            }
          }
          const parsed = cacheClearSchema.safeParse(rawBody);
          if (!parsed.success) {
            return json({ error: "Invalid cache clear payload." }, 400);
          }
          const { programSlug, projectId } = parsed.data;
          if ((programSlug && !projectId) || (!programSlug && projectId)) {
            return json({ error: "Provide both programSlug and projectId, or neither to clear all cache." }, 400);
          }
          const auditStore = createSqliteAuditStore();
          const acpStore = createSqliteAcpStore();
          try {
            if (programSlug && projectId) {
              const audits = auditStore.deleteForProject(programSlug, projectId);
              const acpDeleted = acpStore.clearProject(programSlug, projectId);
              return json({
                ok: true,
                scope: "project",
                deleted: { audits, ...acpDeleted },
              });
            }
            const audits = auditStore.clearAll();
            const acpDeleted = acpStore.clearAll();
            return json({
              ok: true,
              scope: "all",
              deleted: { audits, ...acpDeleted },
            });
          } finally {
            auditStore.close();
            acpStore.close();
          }
        }

        if (request.method === "POST" && pathname === "/api/checks/run") {
          const bodyRes = await parseJson(request, checkRunSchema);
          if (!bodyRes.ok) return withCors(bodyRes.response, cors);
          const job = jobs.startCheckJob(bodyRes.data);
          return json({ ok: true, job }, 202);
        }

        if (request.method === "POST" && pathname === "/api/triage/run") {
          const bodyRes = await parseJson(request, triageRunSchema);
          if (!bodyRes.ok) return withCors(bodyRes.response, cors);
          const job = jobs.startTriageJob({
            ...bodyRes.data,
            source: "manual",
          });
          return json({ ok: true, job }, 202);
        }

        // --- ACP Sessions & Direct Chat ---
        if (request.method === "GET" && pathname === "/api/acp/sessions") {
          const program = url.searchParams.get("program")?.trim();
          const projectId = url.searchParams.get("id")?.trim();
          if (!program || !projectId) {
            return json({ error: "Missing required query parameters: program and id" }, 400);
          }

          const acpStore = createSqliteAcpStore();
          try {
            const acpCfg = resolveAcpConfig(config);
            const providerCmds = acpCfg ? acpStore.getProviderCommands(acpCfg.provider) : [];
            const availableCommands =
              providerCmds.length > 0
                ? providerCmds
                : acpStore.getAvailableCommands(program, projectId);
            const sessions = acpStore.listSessions(program, projectId).map((session) => ({
              ...session,
              entries: acpStore.getTranscript(session.sessionId),
            }));
            return json({
              program,
              projectId,
              configured: acpCfg,
              sandboxBackend: config.runner?.backend ?? "auto",
              availableCommands,
              sessions,
            });
          } finally {
            acpStore.close();
          }
        }

        if (request.method === "POST" && pathname === "/api/acp/commands") {
          const bodyRes = await parseJson(request, acpCommandsProbeSchema);
          if (!bodyRes.ok) return withCors(bodyRes.response, cors);

          const acpConfig = resolveAcpConfig(config);
          if (!acpConfig) {
            return json({ ok: true, availableCommands: [] });
          }

          const acpStore = createSqliteAcpStore();
          try {
            const availableCommands = await probeAcpAvailableCommands({
              provider: acpConfig.provider,
              model: acpConfig.model,
              programSlug: bodyRes.data.programSlug,
              projectId: bodyRes.data.projectId,
              acpStore,
            });
            broadcast("acp", {
              kind: "commands",
              programSlug: bodyRes.data.programSlug,
              projectId: bodyRes.data.projectId,
              text: "",
              commands: availableCommands,
            });
            return json({ ok: true, availableCommands });
          } catch (err) {
            const providerCached = acpStore.getProviderCommands(acpConfig.provider);
            return json(
              {
                ok: false,
                availableCommands:
                  providerCached.length > 0
                    ? providerCached
                    : acpStore.getAvailableCommands(
                        bodyRes.data.programSlug,
                        bodyRes.data.projectId,
                      ),
                error: err instanceof Error ? err.message : String(err),
              },
              502,
            );
          } finally {
            acpStore.close();
          }
        }

        if (request.method === "POST" && pathname === "/api/acp/chat") {
          const bodyRes = await parseJson(request, acpChatSchema);
          if (!bodyRes.ok) return withCors(bodyRes.response, cors);
          const job = jobs.startChatJob(bodyRes.data);
          return json({ ok: true, job }, 202);
        }

        // --- Local SSE stream ---
        if (request.method === "GET" && pathname === "/api/events") {
          const encoder = new TextEncoder();
          let cleanup = () => {};

          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              const send = (chunk: string) => {
                try {
                  controller.enqueue(encoder.encode(chunk));
                } catch {
                  cleanup();
                }
              };
              subscribers.add(send);
              send(
                `event: heartbeat\ndata: ${JSON.stringify({ serverTime: new Date().toISOString() })}\n\n`,
              );
              const timer = setInterval(() => {
                send(
                  `event: heartbeat\ndata: ${JSON.stringify({ serverTime: new Date().toISOString() })}\n\n`,
                );
              }, 15_000);
              cleanup = () => {
                clearInterval(timer);
                subscribers.delete(send);
              };
              request.signal.addEventListener("abort", cleanup, { once: true });
            },
            cancel() {
              cleanup();
            },
          });

          return withCors(
            new Response(stream, {
              headers: {
                "content-type": "text/event-stream",
                "cache-control": "no-cache, no-transform",
                connection: "keep-alive",
              },
            }),
            cors,
          );
        }

        return json({ error: `Not found: ${request.method} ${pathname}` }, 404);
      } catch (err) {
        return json(
          { error: err instanceof Error ? err.message : String(err) },
          500,
        );
      }
    },
  });

  boundPort = server.port ?? listenPort;

  await bridge.start();
  if (options.enableBackground) {
    jobs.startBackgroundLoop();
  }

  return {
    port: server.port ?? listenPort,
    url: `http://127.0.0.1:${server.port ?? listenPort}`,
    bridge,
    jobs,
    async stop() {
      jobs.stopBackgroundLoop();
      await bridge.stop();
      server.stop(true);
    },
  };
}
