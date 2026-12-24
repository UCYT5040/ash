import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { resolveCliLaunchCommand } from "../src/runner/demo-launcher";
import { createSqliteDemoStore } from "../src/runner/demo-store";
import {
  buildTerminalSpawnArgs,
  detectEnvironment,
  validateHttpUrl,
} from "../src/runner/platform";
import { RunnerError } from "../src/runner/types";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ash-demo-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("runner/demo-launcher", () => {
  test("resolveCliLaunchCommand follows --help -> --version -> main -> clipboard chain", async () => {
    const helpOk = await resolveCliLaunchCommand("./tool", {
      probe: async (cmd) => cmd.endsWith("--help"),
    });
    expect(helpOk).toMatchObject({ mode: "command", command: "./tool --help" });

    const versionOk = await resolveCliLaunchCommand("./tool", {
      probe: async (cmd) => cmd.endsWith("--version"),
    });
    expect(versionOk).toMatchObject({ mode: "command", command: "./tool --version" });

    const fallbackMain = await resolveCliLaunchCommand("./tool", {
      probe: async () => false,
    });
    expect(fallbackMain).toMatchObject({ mode: "command", command: "./tool" });

    const sudoClip = await resolveCliLaunchCommand("my-net-tool", {
      needsSudo: true,
      probe: async () => true,
    });
    expect(sudoClip).toMatchObject({
      mode: "clipboard",
      command: null,
      clipboardText: "my-net-tool",
    });

    const manualClip = await resolveCliLaunchCommand("my-cli", {
      clipboardOnly: true,
    });
    expect(manualClip).toMatchObject({
      mode: "clipboard",
      command: null,
      clipboardText: "my-cli",
    });
  });
});

describe("runner/platform", () => {
  test("detectEnvironment handles Linux and WSL", () => {
    const linux = detectEnvironment({
      platform: "linux",
      env: {},
      procVersion: "Linux version 6.12",
      commandExists: (c) => ["ptyxis", "wl-copy", "xdg-open"].includes(c),
    });
    expect(linux).toEqual({
      os: "linux",
      isWsl: false,
      terminal: "ptyxis",
      clipboard: "wl-copy",
      browserOpener: "xdg-open",
    });

    const wsl = detectEnvironment({
      platform: "linux",
      env: { WSL_DISTRO_NAME: "Ubuntu" },
      commandExists: (c) => ["wt.exe", "clip.exe", "wslview"].includes(c),
    });
    expect(wsl).toEqual({
      os: "linux",
      isWsl: true,
      terminal: "wt.exe",
      clipboard: "clip.exe",
      browserOpener: "wslview",
    });
  });

  test("buildTerminalSpawnArgs keeps terminal open until Enter on Linux and WSL", () => {
    const ptyxis = buildTerminalSpawnArgs("ptyxis", ["./app", "--help"], {
      title: "Demo",
      keepOpen: true,
    });
    expect(ptyxis[0]).toBe("ptyxis");
    expect(ptyxis.join(" ")).toContain("Press Enter to close");

    const wt = buildTerminalSpawnArgs("wt.exe", ["./app", "--help"], {
      keepOpen: true,
    });
    expect(wt.slice(0, 2)).toEqual(["wt.exe", "wsl.exe"]);
    expect(wt.join(" ")).toContain("Press Enter to close");

    const empty = buildTerminalSpawnArgs("ptyxis", null);
    expect(empty.slice(-2)).toEqual(["sh", "-l"]);
  });

  test("validateHttpUrl allows http(s) and rejects unsafe schemes", () => {
    expect(validateHttpUrl("https://example.com")).toBe("https://example.com/");
    expect(() => validateHttpUrl("javascript:alert(1)")).toThrow(RunnerError);
    expect(() => validateHttpUrl("file:///etc/passwd")).toThrow(RunnerError);
  });
});

describe("runner/demo-store", () => {
  test("persists demo state across reopen and supports upsert/remove", async () => {
    const dir = await makeTempDir();
    const dbPath = path.join(dir, "audits.db");

    const store1 = createSqliteDemoStore(dbPath);
    store1.upsert({
      programSlug: "prog_1",
      projectId: "sub_1",
      backend: "podman",
      containerName: "ash-run-abc",
      pid: 1234,
      scratchDir: "/tmp/scratch-1",
      commandLine: "./app --help",
      state: {
        projectId: "sub_1",
        programSlug: "prog_1",
        status: "running",
        launchMode: "terminal",
        startedAt: "2026-12-24T20:00:00.000Z",
      },
    });
    store1.close();

    const store2 = createSqliteDemoStore(dbPath);
    const loaded = store2.get("prog_1", "sub_1");
    expect(loaded?.containerName).toBe("ash-run-abc");
    expect(loaded?.state.status).toBe("running");
    expect(store2.list("prog_1")).toHaveLength(1);

    store2.remove("prog_1", "sub_1");
    expect(store2.get("prog_1", "sub_1")).toBeNull();
    store2.close();
  });

  test("migrates legacy demos table to add profile_dir, cdp_port, and bottle_name", async () => {
    const dir = await makeTempDir();
    const dbPath = path.join(dir, "legacy.db");

    const raw = new Database(dbPath, { create: true });
    raw.exec(`
      CREATE TABLE demos (
        program_slug TEXT NOT NULL,
        project_id TEXT NOT NULL,
        backend TEXT,
        container_name TEXT,
        pid INTEGER,
        scratch_dir TEXT,
        command_line TEXT,
        state_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (program_slug, project_id)
      );
    `);
    raw.close();

    const store = createSqliteDemoStore(dbPath);
    store.upsert({
      programSlug: "prog_1",
      projectId: "sub_2",
      backend: null,
      containerName: null,
      pid: 999,
      scratchDir: null,
      profileDir: "/tmp/chrome-prof",
      cdpPort: 9222,
      bottleName: null,
      commandLine: "https://example.com",
      state: {
        projectId: "sub_2",
        programSlug: "prog_1",
        status: "running",
        launchMode: "browser",
        url: "https://example.com",
        startedAt: "2026-12-24T20:00:00.000Z",
      },
    });
    const loaded = store.get("prog_1", "sub_2");
    expect(loaded?.profileDir).toBe("/tmp/chrome-prof");
    expect(loaded?.cdpPort).toBe(9222);
    store.close();
  });
});
