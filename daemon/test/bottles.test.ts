import { describe, expect, test } from "bun:test";
import {
  buildBottlesRunArgs,
  buildBottlesStopArgs,
  detectBottlesCli,
  FLATPAK_BOTTLES_APP_ID,
  parseBottlesDetailsOutput,
  parseBottlesListOutput,
} from "../src/runner/bottles";
import { resolveBottlesRunner } from "../src/runner/resolve";
import { RunnerError } from "../src/runner/types";

describe("runner/bottles", () => {
  test("detectBottlesCli prefers native bottles-cli and falls back to Flatpak on Linux", async () => {
    const native = await detectBottlesCli({
      platform: "linux",
      which: (cmd) => (cmd === "bottles-cli" ? "/usr/bin/bottles-cli" : null),
      hasFlatpakBottles: async () => true,
    });
    expect(native).toEqual({ mode: "native", prefix: ["bottles-cli"] });

    const flatpak = await detectBottlesCli({
      platform: "linux",
      which: () => null,
      hasFlatpakBottles: async () => true,
    });
    expect(flatpak).toEqual({
      mode: "flatpak",
      prefix: ["flatpak", "run", "--command=bottles-cli", FLATPAK_BOTTLES_APP_ID],
    });

    const nonLinux = await detectBottlesCli({
      platform: "win32",
      which: () => "C:\\bottles-cli.exe",
      hasFlatpakBottles: async () => true,
    });
    expect(nonLinux).toBeNull();
  });

  test("parseBottlesListOutput parses object, array, and plain text listings including sandbox flag", () => {
    const objOut =
      '15:21:22 (INFO) Catalog loaded\n{"Games":{"Name":"Games","Parameters":{"sandbox":false}},"Review":{"Name":"Review","Parameters":{"sandbox":true}}}';
    expect(parseBottlesDetailsOutput(objOut)).toEqual([
      { name: "Games", sandboxed: false },
      { name: "Review", sandboxed: true },
    ]);
    expect(parseBottlesListOutput('INFO loaded\n["Games", "Review"]')).toEqual(["Games", "Review"]);
    expect(parseBottlesListOutput('[{"Name":"Sandboxed"}]')).toEqual(["Sandboxed"]);
    expect(parseBottlesListOutput("Found 2 bottles:\n- Games\n- Review\n")).toEqual([
      "Games",
      "Review",
    ]);
  });

  test("buildBottlesRunArgs and buildBottlesStopArgs construct exact flags", () => {
    expect(
      buildBottlesRunArgs({
        bottleName: "Sandbox",
        executable: "/path/app.exe",
        args: ["--help"],
      }),
    ).toEqual(["run", "-b", "Sandbox", "-e", "/path/app.exe", "--help"]);
    expect(buildBottlesStopArgs("Sandbox")).toEqual(["stop", "-b", "Sandbox"]);
  });

  test("resolveBottlesRunner requires an explicit bottle name and recommends sandboxing", async () => {
    await expect(
      resolveBottlesRunner({
        backendOverride: "bottles",
        bottlesCli: { mode: "flatpak", prefix: ["flatpak", "run", "--command=bottles-cli", FLATPAK_BOTTLES_APP_ID] },
      }),
    ).rejects.toThrow(/sandboxed Bottle/i);

    const runner = await resolveBottlesRunner({
      backendOverride: "bottles",
      bottleNameOverride: "Sandbox",
      bottlesCli: { mode: "native", prefix: ["bottles-cli"] },
    });
    expect(runner.backend).toBe("bottles");

    await expect(
      resolveBottlesRunner({
        backendOverride: "bottles",
        bottleNameOverride: "Sandbox",
        bottlesCli: null,
      }),
    ).rejects.toBeInstanceOf(RunnerError);
  });
});
