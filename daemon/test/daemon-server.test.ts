import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DAEMON_TOKEN_ENV_VAR,
  deleteDaemonToken,
  ensureDaemonToken,
  generateDaemonToken,
  loadAriCookie,
  loadCoordinatorToken,
  loadDaemonToken,
  saveAriCookie,
  saveDaemonToken,
  type CredentialOptions,
  type SecretStore,
} from "../src/config/credentials";
import { readConfig, writeConfig } from "../src/config/store";
import { createDaemonServer } from "../src/server/http";
import {
  applyPairingPayload,
  decodePairingPayload,
  encodePairingPayload,
} from "../src/server/pairing";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ash-daemon-test-"));
  tempDirs.push(dir);
  return dir;
}

function makeMemorySecretStore(): SecretStore & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    async get({ service, name }) {
      return values.get(`${service}:${name}`) ?? null;
    },
    async set({ service, name, value }) {
      values.set(`${service}:${name}`, value);
    },
    async delete({ service, name }) {
      return values.delete(`${service}:${name}`);
    },
  };
}

function makeFailingSecretStore(): SecretStore {
  return {
    async get() {
      throw new Error("no secret service");
    },
    async set() {
      throw new Error("no secret service");
    },
    async delete() {
      throw new Error("no secret service");
    },
  };
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("daemon token credentials", () => {
  test("prefers env > keychain > file and preserves other secrets", async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, "credentials.json");
    const failing = makeFailingSecretStore();
    const memory = makeMemorySecretStore();

    // Save an Ari cookie to the fallback file first.
    await saveAriCookie("ari_session=keep-me", {
      env: {},
      secretStore: failing,
      filePath,
    });

    // Save daemon token to fallback file (0600).
    const fileToken = generateDaemonToken();
    const saved = await saveDaemonToken(fileToken, {
      env: {},
      secretStore: failing,
      filePath,
      platform: "linux",
    });
    expect(saved.backend).toBe("file");
    expect(saved.warning).toBeDefined();

    const mode = (await stat(filePath)).mode & 0o777;
    expect(mode).toBe(0o600);

    const fromFile = await loadDaemonToken({ env: {}, secretStore: failing, filePath });
    expect(fromFile?.source).toBe("file");
    expect(fromFile?.value).toBe(fileToken);

    // Keychain beats file.
    const keychainToken = generateDaemonToken();
    await saveDaemonToken(keychainToken, { env: {}, secretStore: memory, filePath });
    const fromKeychain = await loadDaemonToken({ env: {}, secretStore: memory, filePath });
    expect(fromKeychain?.source).toBe("keychain");
    expect(fromKeychain?.value).toBe(keychainToken);

    // Env beats keychain.
    const envToken = generateDaemonToken();
    const fromEnv = await loadDaemonToken({
      env: { [DAEMON_TOKEN_ENV_VAR]: envToken },
      secretStore: memory,
      filePath,
    });
    expect(fromEnv?.source).toBe("env");
    expect(fromEnv?.value).toBe(envToken);

    // Delete daemon token without wiping the Ari cookie.
    const deleted = await deleteDaemonToken({ env: {}, secretStore: memory, filePath });
    expect(deleted.deletedFromKeychain).toBe(true);
    const cookieStillThere = await loadAriCookie({ env: {}, secretStore: failing, filePath });
    expect(cookieStillThere?.value).toBe("ari_session=keep-me");
  });

  test("ensureDaemonToken creates, reuses, and rotates", async () => {
    const dir = await makeTempDir();
    const opts: CredentialOptions = {
      env: {},
      secretStore: makeMemorySecretStore(),
      filePath: path.join(dir, "credentials.json"),
    };

    const first = await ensureDaemonToken(opts);
    expect(first.created).toBe(true);
    expect(first.token.startsWith("ash_dm_")).toBe(true);

    const second = await ensureDaemonToken(opts);
    expect(second.created).toBe(false);
    expect(second.token).toBe(first.token);

    const rotated = await ensureDaemonToken({ ...opts, rotate: true });
    expect(rotated.created).toBe(true);
    expect(rotated.token).not.toBe(first.token);
  });
});

describe("pairing payload", () => {
  test("encodePairingPayload and decodePairingPayload round-trip", () => {
    const payload = {
      daemonToken: generateDaemonToken(),
      coordinatorUrl: "https://ash.example.com",
      coordinatorToken: "ash_rv_secret_123",
      reviewerId: "U0921E013H7",
      webOrigin: "https://ash.example.com",
    };
    const encoded = encodePairingPayload(payload);
    const decoded = decodePairingPayload(encoded);
    expect(decoded).toEqual(payload);
  });

  test("decodePairingPayload rejects malformed input", () => {
    expect(() => decodePairingPayload("not-valid-base64-json!!!")).toThrow();
  });

  test("applyPairingPayload persists tokens, coordinator config, and allowedOrigins", async () => {
    const dir = await makeTempDir();
    const configPath = path.join(dir, "config.json");
    const credentialOptions: CredentialOptions = {
      env: {},
      secretStore: makeMemorySecretStore(),
      filePath: path.join(dir, "credentials.json"),
    };
    const daemonToken = generateDaemonToken();

    const result = await applyPairingPayload(
      {
        daemonToken,
        coordinatorUrl: "https://ash.example.com/",
        coordinatorToken: "ash_rv_test_token",
        reviewerId: "U08HC7N4JJW",
        webOrigin: "https://ash.example.com/dashboard",
      },
      { configPath, credentialOptions },
    );

    expect(result.coordinatorConfigured).toBe(true);
    expect(result.allowedOrigins).toEqual(["https://ash.example.com"]);
    expect(result.daemonId.startsWith("daemon-")).toBe(true);

    const savedConfig = await readConfig(configPath);
    expect(savedConfig.coordinator?.url).toBe("https://ash.example.com");
    expect(savedConfig.coordinator?.reviewerId).toBe("U08HC7N4JJW");
    expect(savedConfig.coordinator?.daemonId).toBe(result.daemonId);
    expect(savedConfig.daemon?.allowedOrigins).toEqual(["https://ash.example.com"]);

    const loadedDaemon = await loadDaemonToken(credentialOptions);
    const loadedCoord = await loadCoordinatorToken(credentialOptions);
    expect(loadedDaemon?.value).toBe(daemonToken);
    expect(loadedCoord?.value).toBe("ash_rv_test_token");
  });
});

describe("daemon HTTP server", () => {
  test("serves /health publicly, protects /api/* with bearer auth, enforces CORS, updates config and secrets", async () => {
    const dir = await makeTempDir();
    const configPath = path.join(dir, "config.json");
    const credentialOptions: CredentialOptions = {
      env: {},
      secretStore: makeMemorySecretStore(),
      filePath: path.join(dir, "credentials.json"),
    };
    const token = generateDaemonToken();

    await writeConfig(
      {
        daemon: {
          allowedOrigins: ["https://ash.example.com"],
        },
      },
      configPath,
    );

    const handle = await createDaemonServer({
      configPath,
      token,
      version: "0.1.0-test",
      port: 0,
      enableBackground: false,
      credentialOptions,
    });

    try {
      expect(handle.url.startsWith("http://127.0.0.1:")).toBe(true);

      // /health is public and leaks no tokens.
      const healthRes = await fetch(`${handle.url}/health`);
      expect(healthRes.status).toBe(200);
      const healthBody = (await healthRes.json()) as Record<string, unknown>;
      expect(healthBody.ok).toBe(true);
      expect(healthBody.version).toBe("0.1.0-test");
      expect(JSON.stringify(healthBody)).not.toContain(token);

      // /api/status requires bearer auth.
      const unauthRes = await fetch(`${handle.url}/api/status`);
      expect(unauthRes.status).toBe(401);

      const wrongTokenRes = await fetch(`${handle.url}/api/status`, {
        headers: { authorization: "Bearer wrong-token" },
      });
      expect(wrongTokenRes.status).toBe(401);

      const authHeaders = {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      };

      const statusRes = await fetch(`${handle.url}/api/status`, { headers: authHeaders });
      expect(statusRes.status).toBe(200);
      const statusBody = (await statusRes.json()) as Record<string, unknown>;
      expect(statusBody.version).toBe("0.1.0-test");
      expect(JSON.stringify(statusBody)).not.toContain(token);

      // CORS allows configured webOrigin and localhost with Private Network Access header.
      const allowedPreflight = await fetch(`${handle.url}/api/status`, {
        method: "OPTIONS",
        headers: { origin: "https://ash.example.com" },
      });
      expect(allowedPreflight.status).toBe(204);
      expect(allowedPreflight.headers.get("access-control-allow-origin")).toBe(
        "https://ash.example.com",
      );
      expect(allowedPreflight.headers.get("access-control-allow-private-network")).toBe("true");

      const localhostPreflight = await fetch(`${handle.url}/api/status`, {
        method: "OPTIONS",
        headers: { origin: "http://localhost:5173" },
      });
      expect(localhostPreflight.status).toBe(204);
      expect(localhostPreflight.headers.get("access-control-allow-origin")).toBe(
        "http://localhost:5173",
      );

      // Unknown origin is rejected on preflight and gets no CORS allow header.
      const deniedPreflight = await fetch(`${handle.url}/api/status`, {
        method: "OPTIONS",
        headers: { origin: "https://evil.example.org" },
      });
      expect(deniedPreflight.status).toBe(403);
      expect(deniedPreflight.headers.get("access-control-allow-origin")).toBeNull();

      // PATCH /api/config updates nested fields and persists to disk.
      const patchRes = await fetch(`${handle.url}/api/config`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({
          daemon: {
            enrolledPrograms: ["demo-prog", "demo-prog", "other-prog"],
            backgroundTriageConcurrency: 2,
          },
          acp: {
            provider: "opencode",
            model: "test-model",
          },
          runner: {
            bottleName: "ash-sandbox",
          },
        }),
      });
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as {
        config: {
          daemon?: { enrolledPrograms?: string[]; backgroundTriageConcurrency?: number };
          acp?: { provider?: string; model?: string };
          runner?: { bottleName?: string };
        };
      };
      expect(patched.config.daemon?.enrolledPrograms).toEqual(["demo-prog", "other-prog"]);
      expect(patched.config.daemon?.backgroundTriageConcurrency).toBe(2);
      expect(patched.config.acp).toEqual({ provider: "opencode", model: "test-model" });
      expect(patched.config.runner?.bottleName).toBe("ash-sandbox");

      const persisted = await readConfig(configPath);
      expect(persisted.daemon?.enrolledPrograms).toEqual(["demo-prog", "other-prog"]);
      expect(persisted.runner?.bottleName).toBe("ash-sandbox");

      // Null clears fields.
      const clearRes = await fetch(`${handle.url}/api/config`, {
        method: "PATCH",
        headers: authHeaders,
        body: JSON.stringify({
          acp: null,
          runner: { bottleName: null },
        }),
      });
      expect(clearRes.status).toBe(200);
      const cleared = await readConfig(configPath);
      expect(cleared.acp).toBeUndefined();
      expect(cleared.runner).toBeUndefined();

      // Secrets can be saved/verified-skipped/deleted without ever being returned.
      const secretCookie = "ari_session=super-secret-value";
      const putSecretRes = await fetch(`${handle.url}/api/secrets/ari`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({ cookie: secretCookie, verify: false }),
      });
      expect(putSecretRes.status).toBe(200);

      const configRes = await fetch(`${handle.url}/api/config`, { headers: authHeaders });
      const configBody = (await configRes.json()) as {
        secrets: { ari: { configured: boolean; source: string | null } };
      };
      expect(configBody.secrets.ari.configured).toBe(true);
      expect(configBody.secrets.ari.source).toBe("keychain");
      expect(JSON.stringify(configBody)).not.toContain(secretCookie);

      const delSecretRes = await fetch(`${handle.url}/api/secrets/ari`, {
        method: "DELETE",
        headers: authHeaders,
      });
      expect(delSecretRes.status).toBe(200);

      const configAfterDel = (await (
        await fetch(`${handle.url}/api/config`, { headers: authHeaders })
      ).json()) as { secrets: { ari: { configured: boolean } } };
      expect(configAfterDel.secrets.ari.configured).toBe(false);

      // Capabilities & jobs endpoints return valid structures.
      const acpRes = await fetch(`${handle.url}/api/capabilities/acp`, { headers: authHeaders });
      expect(acpRes.status).toBe(200);
      const acpBody = (await acpRes.json()) as { providers: unknown[] };
      expect(Array.isArray(acpBody.providers)).toBe(true);

      const jobsRes = await fetch(`${handle.url}/api/jobs`, { headers: authHeaders });
      expect(jobsRes.status).toBe(200);
      expect(await jobsRes.json()).toEqual({ jobs: [] });

      // /api/ari/queue validates program param and missing Ari cookie.
      const queueNoProg = await fetch(`${handle.url}/api/ari/queue`, { headers: authHeaders });
      expect(queueNoProg.status).toBe(400);

      const queueBadPage = await fetch(`${handle.url}/api/ari/queue?program=demo&page=0`, {
        headers: authHeaders,
      });
      expect(queueBadPage.status).toBe(400);

      const queueNoCookie = await fetch(`${handle.url}/api/ari/queue?program=demo`, {
        headers: authHeaders,
      });
      expect(queueNoCookie.status).toBe(400);

      // /api/ari/project and /api/ari/readme validate required params and missing Ari cookie.
      expect(
        (await fetch(`${handle.url}/api/ari/project`, { headers: authHeaders })).status,
      ).toBe(400);
      expect(
        (await fetch(`${handle.url}/api/ari/project?program=demo&id=p1`, { headers: authHeaders }))
          .status,
      ).toBe(400);
      expect(
        (await fetch(`${handle.url}/api/ari/readme?program=demo`, { headers: authHeaders })).status,
      ).toBe(400);
      expect(
        (await fetch(`${handle.url}/api/ari/readme?program=demo&id=p1`, { headers: authHeaders }))
          .status,
      ).toBe(400);

      // /api/ari/draft validates payload and missing Ari cookie.
      const badDraftRes = await fetch(`${handle.url}/api/ari/draft`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ programSlug: "demo", projectId: "p1" }),
      });
      expect(badDraftRes.status).toBe(400);

      const draftNoCookieRes = await fetch(`${handle.url}/api/ari/draft`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({
          programSlug: "demo",
          projectId: "p1",
          draft: {
            note: "Hi!",
            audit: "Looks good",
            technicalFeatures: "TS web app",
            deflationReason: "",
            adjustments: {},
            deflateSeconds: null,
            collaboratorDeflates: {},
            collaboratorNotes: {},
            fieldValues: {},
            checks: [],
            fixChecks: [],
          },
        }),
      });
      expect(draftNoCookieRes.status).toBe(400);

      // /api/ari/draft succeeds with cookie and mocked Ari endpoint.
      const origFetch = globalThis.fetch;
      await fetch(`${handle.url}/api/secrets/ari`, {
        method: "PUT",
        headers: authHeaders,
        body: JSON.stringify({ cookie: "ari_session=test-draft", verify: false }),
      });
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const u = String(input);
        if (u.includes("ari.hackclub.com/p/demo/review/p1/draft")) {
          return Response.json({ ok: true });
        }
        return origFetch(input, init);
      }) as typeof fetch;
      try {
        const okDraftRes = await fetch(`${handle.url}/api/ari/draft`, {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({
            programSlug: "demo",
            projectId: "p1",
            draft: {
              note: "Hi!",
              audit: "Looks good",
              technicalFeatures: "TS web app",
              deflationReason: "",
              adjustments: {},
              deflateSeconds: null,
              collaboratorDeflates: {},
              collaboratorNotes: {},
              fieldValues: {},
              checks: [],
              fixChecks: [],
            },
          }),
        });
        expect(okDraftRes.status).toBe(200);
        expect(await okDraftRes.json()).toEqual({
          ok: true,
          ariUrl: "https://ari.hackclub.com/p/demo/review/p1",
        });
      } finally {
        globalThis.fetch = origFetch;
        await fetch(`${handle.url}/api/secrets/ari`, {
          method: "DELETE",
          headers: authHeaders,
        });
      }

      // /api/acp/sessions, /api/acp/commands, and /api/acp/chat validation.
      expect(
        (await fetch(`${handle.url}/api/acp/sessions`, { headers: authHeaders })).status,
      ).toBe(400);
      const sessRes = await fetch(`${handle.url}/api/acp/sessions?program=demo&id=p1`, {
        headers: authHeaders,
      });
      expect(sessRes.status).toBe(200);
      const sessBody = (await sessRes.json()) as {
        sessions: unknown[];
        availableCommands: unknown[];
      };
      expect(sessBody.sessions).toEqual([]);
      expect(sessBody.availableCommands).toEqual([]);

      const badCommandsRes = await fetch(`${handle.url}/api/acp/commands`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ programSlug: "demo" }),
      });
      expect(badCommandsRes.status).toBe(400);

      const unconfiguredCommandsRes = await fetch(`${handle.url}/api/acp/commands`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ programSlug: "demo", projectId: "p1" }),
      });
      expect(unconfiguredCommandsRes.status).toBe(200);
      expect(await unconfiguredCommandsRes.json()).toEqual({ ok: true, availableCommands: [] });

      const badChatRes = await fetch(`${handle.url}/api/acp/chat`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ programSlug: "demo", projectId: "p1", message: "" }),
      });
      expect(badChatRes.status).toBe(400);

      // /api/jobs/:id/cancel returns 404 for unknown jobs.
      const cancelMissing = await fetch(`${handle.url}/api/jobs/nonexistent/cancel`, {
        method: "POST",
        headers: authHeaders,
      });
      expect(cancelMissing.status).toBe(404);

      // /api/cache/clear validates half-scope and supports all/project clearing.
      const badCache = await fetch(`${handle.url}/api/cache/clear`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ programSlug: "demo" }),
      });
      expect(badCache.status).toBe(400);

      const okCache = await fetch(`${handle.url}/api/cache/clear`, {
        method: "POST",
        headers: authHeaders,
        body: JSON.stringify({ programSlug: "demo", projectId: "p1" }),
      });
      expect(okCache.status).toBe(200);
      const okCacheBody = (await okCache.json()) as { ok: boolean; scope: string };
      expect(okCacheBody.ok).toBe(true);
      expect(okCacheBody.scope).toBe("project");
    } finally {
      await handle.stop();
    }
  });
});
