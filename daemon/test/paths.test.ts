import { describe, expect, test } from "bun:test";
import path from "node:path";
import {
  getAuditsDbPath,
  getCacheDir,
  getConfigDir,
  getConfigPath,
  getCredentialsFilePath,
  getDataDir,
  getRepoCacheDir,
} from "../src/config/paths";

describe("config/paths", () => {
  test("uses XDG_CONFIG_HOME on linux when set", () => {
    const dir = getConfigDir({
      platform: "linux",
      env: { XDG_CONFIG_HOME: "/custom/xdg" },
      homeDir: "/home/alice",
    });
    expect(dir).toBe("/custom/xdg/ash");
    expect(getConfigPath(undefined, { platform: "linux", env: { XDG_CONFIG_HOME: "/custom/xdg" }, homeDir: "/home/alice" })).toBe(
      "/custom/xdg/ash/config.json",
    );
    expect(getCredentialsFilePath(dir, { platform: "linux" })).toBe("/custom/xdg/ash/credentials.json");
  });

  test("falls back to ~/.config/ash on linux", () => {
    expect(
      getConfigDir({
        platform: "linux",
        env: {},
        homeDir: "/home/alice",
      }),
    ).toBe("/home/alice/.config/ash");
  });

  test("uses Library/Application Support/ash on macOS", () => {
    expect(
      getConfigDir({
        platform: "darwin",
        env: {},
        homeDir: "/Users/alice",
      }),
    ).toBe("/Users/alice/Library/Application Support/ash");
  });

  test("uses APPDATA on Windows with roaming fallback", () => {
    expect(
      getConfigDir({
        platform: "win32",
        env: { APPDATA: "C:\\Users\\alice\\AppData\\Roaming" },
        homeDir: "C:\\Users\\alice",
      }),
    ).toBe("C:\\Users\\alice\\AppData\\Roaming\\ash");

    expect(
      getConfigDir({
        platform: "win32",
        env: {},
        homeDir: "C:\\Users\\alice",
      }),
    ).toBe("C:\\Users\\alice\\AppData\\Roaming\\ash");
  });

  test("honors explicit config path override", () => {
    expect(getConfigPath("./my-config.json")).toBe(path.resolve("./my-config.json"));
  });

  test("resolves cross-platform cache and repo cache dirs", () => {
    expect(
      getRepoCacheDir(undefined, {
        platform: "linux",
        env: { XDG_CACHE_HOME: "/tmp/xdg-cache" },
        homeDir: "/home/alice",
      }),
    ).toBe("/tmp/xdg-cache/ash/repos");

    expect(
      getCacheDir({
        platform: "linux",
        env: {},
        homeDir: "/home/alice",
      }),
    ).toBe("/home/alice/.cache/ash");

    expect(
      getCacheDir({
        platform: "darwin",
        env: {},
        homeDir: "/Users/alice",
      }),
    ).toBe("/Users/alice/Library/Caches/ash");

    expect(
      getCacheDir({
        platform: "win32",
        env: { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
        homeDir: "C:\\Users\\alice",
      }),
    ).toBe("C:\\Users\\alice\\AppData\\Local\\ash\\Cache");
  });

  test("resolves cross-platform data dir and audits db path", () => {
    expect(
      getAuditsDbPath(undefined, {
        platform: "linux",
        env: { XDG_DATA_HOME: "/tmp/xdg-data" },
        homeDir: "/home/alice",
      }),
    ).toBe("/tmp/xdg-data/ash/audits.db");

    expect(
      getDataDir({
        platform: "linux",
        env: {},
        homeDir: "/home/alice",
      }),
    ).toBe("/home/alice/.local/share/ash");

    expect(
      getDataDir({
        platform: "darwin",
        env: {},
        homeDir: "/Users/alice",
      }),
    ).toBe("/Users/alice/Library/Application Support/ash");

    expect(
      getDataDir({
        platform: "win32",
        env: { LOCALAPPDATA: "C:\\Users\\alice\\AppData\\Local" },
        homeDir: "C:\\Users\\alice",
      }),
    ).toBe("C:\\Users\\alice\\AppData\\Local\\ash");
  });
});
