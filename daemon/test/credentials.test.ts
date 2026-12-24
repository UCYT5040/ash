import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  CREDENTIAL_ENV_VAR,
  CredentialError,
  DECISIONS_KEY_ENV_VAR,
  deleteAriCookie,
  deleteDecisionApiKey,
  GEMINI_KEY_ENV_VAR,
  JEV_KEY_ENV_VAR,
  loadAriCookie,
  loadDecisionApiKey,
  normalizeCookie,
  saveAriCookie,
  saveDecisionApiKey,
  type SecretStore,
} from "../src/config/credentials";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ash-creds-"));
  tempDirs.push(dir);
  return dir;
}

function makeMemorySecretStore(initial?: string): SecretStore & { value: string | null } {
  const store = {
    value: initial ?? null,
    async get() {
      return store.value;
    },
    async set(options: { value: string }) {
      store.value = options.value;
    },
    async delete() {
      const existed = store.value !== null;
      store.value = null;
      return existed;
    },
  };
  return store;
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

describe("config/credentials", () => {
  test("normalizeCookie trims whitespace, strips Cookie: prefix, and converts name:value format", () => {
    expect(normalizeCookie("  Cookie: session=abc; foo=bar \n")).toBe("session=abc; foo=bar");
    expect(normalizeCookie("session=xyz")).toBe("session=xyz");
    expect(normalizeCookie('ari_session:"abc-123"')).toBe("ari_session=abc-123");
    expect(normalizeCookie("ari_session: 'abc-123'")).toBe("ari_session=abc-123");
    expect(normalizeCookie("ari_session:abc-123")).toBe("ari_session=abc-123");
    expect(() => normalizeCookie('ari_session:""')).toThrow(CredentialError);
    expect(() => normalizeCookie("   ")).toThrow(CredentialError);
    expect(() => normalizeCookie("session=a\r\nX-Injected: 1")).toThrow(CredentialError);
  });

  test("loadAriCookie prefers env > keychain > file", async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, "credentials.json");
    const failing = makeFailingSecretStore();
    await saveAriCookie("session=file", { filePath, secretStore: failing, platform: "linux" });

    const keychain = makeMemorySecretStore("session=keychain");

    const fromFile = await loadAriCookie({
      env: {},
      filePath,
      secretStore: failing,
      platform: "linux",
    });
    expect(fromFile?.source).toBe("file");
    expect(fromFile?.value).toBe("session=file");
    expect(fromFile?.keychainError).toContain("no secret service");
    expect(fromFile?.fileMode).toBe(0o600);

    const fromKeychain = await loadAriCookie({
      env: {},
      filePath,
      secretStore: keychain,
      platform: "linux",
    });
    expect(fromKeychain?.source).toBe("keychain");
    expect(fromKeychain?.value).toBe("session=keychain");

    const fromEnv = await loadAriCookie({
      env: { [CREDENTIAL_ENV_VAR]: "session=env" },
      filePath,
      secretStore: keychain,
      platform: "linux",
    });
    expect(fromEnv?.source).toBe("env");
    expect(fromEnv?.value).toBe("session=env");
  });

  test("saveAriCookie falls back to 0600 file when Bun.secrets fails", async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, "credentials.json");

    const result = await saveAriCookie("Cookie: sid=123", {
      filePath,
      secretStore: makeFailingSecretStore(),
      platform: "linux",
    });
    expect(result.backend).toBe("file");
    expect(result.warning).toBeDefined();

    const mode = (await stat(filePath)).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  test("saveAriCookie removes stale fallback file when keychain succeeds", async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, "credentials.json");
    await saveAriCookie("sid=old", {
      filePath,
      secretStore: makeFailingSecretStore(),
      platform: "linux",
    });

    const keychain = makeMemorySecretStore();
    const saved = await saveAriCookie("sid=new", {
      filePath,
      secretStore: keychain,
      platform: "linux",
    });
    expect(saved.backend).toBe("keychain");
    expect(await Bun.file(filePath).exists()).toBe(false);
    expect(keychain.value).toBe("sid=new");
  });

  test("deleteAriCookie clears both keychain and fallback file and warns if env var is set", async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, "credentials.json");
    await saveAriCookie("sid=file", {
      filePath,
      secretStore: makeFailingSecretStore(),
      platform: "linux",
    });

    const keychain = makeMemorySecretStore("sid=keychain");
    const result = await deleteAriCookie({
      env: { [CREDENTIAL_ENV_VAR]: "sid=env" },
      filePath,
      secretStore: keychain,
      platform: "linux",
    });
    expect(result.deletedFromKeychain).toBe(true);
    expect(result.deletedFromFile).toBe(true);
    expect(result.envStillSet).toBe(true);
    expect(result.warnings.length).toBe(1);
  });

  test("decision API keys coexist with Ari cookie and follow env precedence", async () => {
    const dir = await makeTempDir();
    const filePath = path.join(dir, "credentials.json");
    const failing = makeFailingSecretStore();

    await saveAriCookie("ari_session=abc", { filePath, secretStore: failing, platform: "linux" });
    await saveDecisionApiKey("jev", "jev-file-key", {
      filePath,
      secretStore: failing,
      platform: "linux",
    });
    await saveDecisionApiKey("gemini", "gem-file-key", {
      filePath,
      secretStore: failing,
      platform: "linux",
    });

    const fromFile = await loadDecisionApiKey("jev", {
      env: {},
      filePath,
      secretStore: failing,
      platform: "linux",
    });
    expect(fromFile?.source).toBe("file");
    expect(fromFile?.value).toBe("jev-file-key");

    const fromProvEnv = await loadDecisionApiKey("jev", {
      env: { [JEV_KEY_ENV_VAR]: "jev-env-key" },
      filePath,
      secretStore: failing,
      platform: "linux",
    });
    expect(fromProvEnv?.source).toBe("env");
    expect(fromProvEnv?.envVar).toBe(JEV_KEY_ENV_VAR);
    expect(fromProvEnv?.value).toBe("jev-env-key");

    const fromGenericEnv = await loadDecisionApiKey("gemini", {
      env: { [GEMINI_KEY_ENV_VAR]: "gem-env", [DECISIONS_KEY_ENV_VAR]: "override-key" },
      filePath,
      secretStore: failing,
      platform: "linux",
    });
    expect(fromGenericEnv?.source).toBe("env");
    expect(fromGenericEnv?.envVar).toBe(DECISIONS_KEY_ENV_VAR);
    expect(fromGenericEnv?.value).toBe("override-key");

    // Deleting jev key preserves ariCookie and gemini key.
    await deleteDecisionApiKey("jev", { filePath, secretStore: failing, platform: "linux" });
    expect((await loadAriCookie({ env: {}, filePath, secretStore: failing, platform: "linux" }))?.value).toBe(
      "ari_session=abc",
    );
    expect(
      (await loadDecisionApiKey("gemini", { env: {}, filePath, secretStore: failing, platform: "linux" }))?.value,
    ).toBe("gem-file-key");
    expect(await loadDecisionApiKey("jev", { env: {}, filePath, secretStore: failing, platform: "linux" })).toBeNull();
  });
});
