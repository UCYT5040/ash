import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  BASE_URL_ENV_VAR,
  ConfigError,
  DEFAULT_ARI_BASE_URL,
  readConfig,
  resolveBaseUrl,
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
});
