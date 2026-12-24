import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  BASE_URL_ENV_VAR,
  ConfigError,
  DEFAULT_ARI_BASE_URL,
  DEFAULT_CPU_LIMIT,
  DEFAULT_DECISIONS_ENDPOINTS,
  DEFAULT_DECISIONS_MODELS,
  DEFAULT_MEMORY_LIMIT,
  DEFAULT_PIDS_LIMIT,
  readConfig,
  resolveBaseUrl,
  resolveDecisionsConfig,
  resolveRunnerConfig,
  writeConfig,
} from "../src/config/store";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ash-store-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("config/store", () => {
  test("returns empty object when config file is missing", async () => {
    const dir = await makeTempDir();
    const cfg = await readConfig(path.join(dir, "missing.json"));
    expect(cfg).toEqual({});
  });

  test("writes and reads back validated config", async () => {
    const dir = await makeTempDir();
    const configPath = path.join(dir, "nested", "config.json");
    await writeConfig({ ariBaseUrl: "https://example.com", defaultProgram: "summer" }, configPath);
    const loaded = await readConfig(configPath);
    expect(loaded).toEqual({ ariBaseUrl: "https://example.com", defaultProgram: "summer" });
  });

  test("throws ConfigError on invalid JSON", async () => {
    const dir = await makeTempDir();
    const configPath = path.join(dir, "config.json");
    await writeFile(configPath, "{ not json", "utf8");
    await expect(readConfig(configPath)).rejects.toBeInstanceOf(ConfigError);
  });

  test("throws ConfigError on schema mismatch", async () => {
    const dir = await makeTempDir();
    const configPath = path.join(dir, "config.json");
    await writeFile(configPath, JSON.stringify({ ariBaseUrl: "ftp://invalid.example" }), "utf8");
    await expect(readConfig(configPath)).rejects.toBeInstanceOf(ConfigError);
  });

  test("resolveBaseUrl follows flag > env > config > default precedence and strips trailing slashes", () => {
    expect(resolveBaseUrl({}, undefined, {})).toBe(DEFAULT_ARI_BASE_URL);
    expect(resolveBaseUrl({ ariBaseUrl: "https://cfg.example/" }, undefined, {})).toBe(
      "https://cfg.example",
    );
    expect(
      resolveBaseUrl(
        { ariBaseUrl: "https://cfg.example" },
        undefined,
        { [BASE_URL_ENV_VAR]: "https://env.example///" },
      ),
    ).toBe("https://env.example");
    expect(
      resolveBaseUrl(
        { ariBaseUrl: "https://cfg.example" },
        "https://flag.example/",
        { [BASE_URL_ENV_VAR]: "https://env.example" },
      ),
    ).toBe("https://flag.example");
  });

  test("resolveDecisionsConfig returns null when provider is unset and fills defaults otherwise", () => {
    expect(resolveDecisionsConfig({})).toBeNull();
    expect(resolveDecisionsConfig({ decisions: { endpoint: "https://proxy.example/dec" } })).toBeNull();

    expect(resolveDecisionsConfig({ decisions: { provider: "jev" } })).toEqual({
      provider: "jev",
      endpoint: DEFAULT_DECISIONS_ENDPOINTS.jev,
      model: DEFAULT_DECISIONS_MODELS.jev,
    });

    expect(
      resolveDecisionsConfig({
        decisions: {
          provider: "gemini",
          endpoint: "https://proxy.example/v1beta/decisions",
          model: "gemini-decision-custom",
        },
      }),
    ).toEqual({
      provider: "gemini",
      endpoint: "https://proxy.example/v1beta/decisions",
      model: "gemini-decision-custom",
    });
  });

  test("resolveRunnerConfig applies safe defaults and preserves overrides", () => {
    expect(resolveRunnerConfig({})).toEqual({
      backend: "auto",
      memoryLimit: DEFAULT_MEMORY_LIMIT,
      cpuLimit: DEFAULT_CPU_LIMIT,
      pidsLimit: DEFAULT_PIDS_LIMIT,
      browser: "default",
    });

    expect(
      resolveRunnerConfig({
        runner: {
          backend: "podman",
          defaultImage: "ubuntu:24.04",
          memoryLimit: "2g",
          cpuLimit: 4,
          pidsLimit: 512,
          terminal: "ptyxis",
          browser: "chromium",
        },
      }),
    ).toEqual({
      backend: "podman",
      defaultImage: "ubuntu:24.04",
      memoryLimit: "2g",
      cpuLimit: 4,
      pidsLimit: 512,
      terminal: "ptyxis",
      browser: "chromium",
    });
  });
});
