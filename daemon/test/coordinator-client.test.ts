import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  COORDINATOR_TOKEN_ENV_VAR,
  deleteCoordinatorToken,
  loadCoordinatorToken,
  saveCoordinatorToken,
  type SecretStore,
} from "../src/config/credentials";
import { resolveCoordinatorConfig } from "../src/config/store";
import { CoordinatorClient, LeaseConflictError } from "../src/coordinator/client";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ash-coord-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function makeFailingSecretStore(): SecretStore {
  return {
    async get() {
      throw new Error("no keychain");
    },
    async set() {
      throw new Error("no keychain");
    },
    async delete() {
      throw new Error("no keychain");
    },
  };
}

describe("config/coordinator credentials", () => {
  test("follows env > keychain > 0600 file precedence and clears cleanly", async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, "credentials.json");
    const secretStore = makeFailingSecretStore();

    const saved = await saveCoordinatorToken("ash_rv_file_token", {
      env: {},
      secretStore,
      filePath,
      platform: "linux",
    });
    expect(saved.backend).toBe("file");

    const fromFile = await loadCoordinatorToken({
      env: {},
      secretStore,
      filePath,
      platform: "linux",
    });
    expect(fromFile?.source).toBe("file");
    expect(fromFile?.value).toBe("ash_rv_file_token");

    const fromEnv = await loadCoordinatorToken({
      env: { [COORDINATOR_TOKEN_ENV_VAR]: "ash_rv_env_token" },
      secretStore,
      filePath,
      platform: "linux",
    });
    expect(fromEnv?.source).toBe("env");
    expect(fromEnv?.value).toBe("ash_rv_env_token");

    const del = await deleteCoordinatorToken({
      env: {},
      secretStore,
      filePath,
      platform: "linux",
    });
    expect(del.deletedFromFile).toBe(true);
    expect(
      await loadCoordinatorToken({ env: {}, secretStore, filePath, platform: "linux" }),
    ).toBeNull();
  });

  test("resolveCoordinatorConfig requires url, daemonId, and reviewerId", () => {
    expect(resolveCoordinatorConfig({})).toBeNull();
    expect(resolveCoordinatorConfig({ coordinator: { url: "http://localhost:5173" } })).toBeNull();
    expect(
      resolveCoordinatorConfig({
        coordinator: {
          url: "http://localhost:5173/",
          daemonId: "d1",
          reviewerId: "alice",
        },
      }),
    ).toEqual({
      url: "http://localhost:5173",
      daemonId: "d1",
      reviewerId: "alice",
    });
  });
});

describe("coordinator/client", () => {
  test("sends Bearer token, validates responses, and maps 409 lease conflict to LeaseConflictError", async () => {
    const calls: Array<{ url: string; method: string; auth: string | null }> = [];
    const lease = {
      programSlug: "prog_1",
      projectId: "sub_1",
      daemonId: "d_other",
      reviewerId: "bob",
      status: "running",
      acquiredAt: "2026-12-24T22:00:00.000Z",
      heartbeatAt: "2026-12-24T22:00:00.000Z",
      expiresAt: "2026-12-24T22:02:00.000Z",
    };

    const client = new CoordinatorClient({
      baseUrl: "http://coord.local/",
      token: "ash_rv_test",
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const headers = new Headers(init?.headers);
        calls.push({ url, method: init?.method ?? "GET", auth: headers.get("authorization") });

        if (url.endsWith("/api/v1/leases/acquire")) {
          return Response.json(
            { acquired: false, lease, reason: "Leased by d_other" },
            { status: 409 },
          );
        }
        if (url.endsWith("/api/v1/daemons/register")) {
          return Response.json({
            ok: true,
            daemonId: "d1",
            serverTime: "2026-12-24T22:00:00.000Z",
            heartbeatIntervalMs: 30_000,
            leaseTtlMs: 120_000,
          });
        }
        return Response.json({ error: "not found" }, { status: 404 });
      }) as typeof fetch,
    });

    const reg = await client.register({
      daemonId: "d1",
      reviewerId: "alice",
      version: "0.1.0",
      platform: "linux",
      sandboxMode: "container",
      programs: ["prog_1"],
    });
    expect(reg.leaseTtlMs).toBe(120_000);

    await expect(
      client.acquireLease({
        daemonId: "d1",
        reviewerId: "alice",
        programSlug: "prog_1",
        projectId: "sub_1",
      }),
    ).rejects.toBeInstanceOf(LeaseConflictError);

    expect(calls[0]?.auth).toBe("Bearer ash_rv_test");
  });
});
