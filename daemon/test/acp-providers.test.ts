import { describe, expect, test } from "bun:test";
import {
  buildAcpLaunchArgs,
  detectAcpProviders,
  parseModelListOutput,
} from "../src/acp/providers";
import { resolveAcpConfig } from "../src/config/store";

describe("acp/providers", () => {
  test("detectAcpProviders detects installed binaries across all 4 providers", () => {
    const found = detectAcpProviders({
      which: (cmd) => {
        if (cmd === "opencode") return "/usr/local/bin/opencode";
        if (cmd === "agy") return "/usr/local/bin/agy";
        if (cmd === "grok") return "/usr/local/bin/grok";
        return null;
      },
    });
    expect(found.map((p) => p.id)).toEqual(["opencode", "antigravity", "grok"]);
  });

  test("parseModelListOutput strips headers/duplicates and extracts model IDs", () => {
    const out = [
      "Available models:",
      "vercel/deepseek/deepseek-v4.1-flash",
      "google-vertex/claude-opus-5@default  (default)",
      "vercel/deepseek/deepseek-v4.1-flash",
      "# comment",
    ].join("\n");
    expect(parseModelListOutput(out)).toEqual([
      "vercel/deepseek/deepseek-v4.1-flash",
      "google-vertex/claude-opus-5@default",
    ]);
  });

  test("buildAcpLaunchArgs matches each provider CLI convention", () => {
    expect(buildAcpLaunchArgs("opencode", "/bin/opencode", "m1")).toEqual([
      "/bin/opencode",
      "acp",
    ]);
    expect(buildAcpLaunchArgs("antigravity", "/bin/agy", "m2")).toEqual([
      "/bin/agy",
      "acp",
      "--model",
      "m2",
    ]);
    expect(buildAcpLaunchArgs("grok", "/bin/grok", "m3")).toEqual([
      "/bin/grok",
      "agent",
      "stdio",
      "--model",
      "m3",
    ]);
  });

  test("resolveAcpConfig never assumes defaults unless both provider and model are set", () => {
    expect(resolveAcpConfig({})).toBeNull();
    expect(resolveAcpConfig({ acp: { provider: "opencode" } })).toBeNull();
    expect(resolveAcpConfig({ acp: { model: "foo" } })).toBeNull();
    expect(resolveAcpConfig({ acp: { provider: "opencode", model: "foo" } })).toEqual({
      provider: "opencode",
      model: "foo",
    });
  });
});
