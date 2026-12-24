import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createSqliteBrowserScriptStore, type BrowserScript } from "../src/runner/browser-scripts";
import {
  findChromiumBinary,
  injectScriptsAndNavigate,
  scriptMatchesUrl,
} from "../src/runner/chromium";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ash-chrome-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("runner/chromium", () => {
  test("findChromiumBinary honors preferred path, Linux candidates, and WSL fallback", () => {
    expect(
      findChromiumBinary({
        preferred: "/opt/custom/chrome",
        fileExists: (p) => p === "/opt/custom/chrome",
        which: () => null,
        isWsl: false,
      }),
    ).toBe("/opt/custom/chrome");

    expect(
      findChromiumBinary({
        fileExists: () => false,
        which: (cmd) => (cmd === "google-chrome" ? "/usr/bin/google-chrome" : null),
        isWsl: false,
      }),
    ).toBe("/usr/bin/google-chrome");

    expect(
      findChromiumBinary({
        fileExists: (p) => p === "/mnt/c/Program Files/Google/Chrome/Application/chrome.exe",
        which: () => null,
        isWsl: true,
      }),
    ).toBe("/mnt/c/Program Files/Google/Chrome/Application/chrome.exe");
  });

  test("scriptMatchesUrl supports empty, prefix, and wildcard patterns", () => {
    expect(scriptMatchesUrl({}, "https://example.com/foo")).toBe(true);
    expect(scriptMatchesUrl({ matchUrl: "https://example.com" }, "https://example.com/app")).toBe(
      true,
    );
    expect(scriptMatchesUrl({ matchUrl: "https://other.com" }, "https://example.com/app")).toBe(
      false,
    );
    expect(
      scriptMatchesUrl({ matchUrl: "https://*.vercel.app/*" }, "https://my-app.vercel.app/play"),
    ).toBe(true);
    expect(
      scriptMatchesUrl({ matchUrl: "https://*.vercel.app/*" }, "https://my-app.netlify.app/play"),
    ).toBe(false);
  });

  test("injectScriptsAndNavigate registers scripts before navigating via CDP", async () => {
    const receivedMethods: Array<{ method: string; params?: Record<string, unknown> }> = [];
    const server = Bun.serve({
      port: 0,
      fetch(req, srv) {
        if (srv.upgrade(req)) return;
        return new Response("not found", { status: 404 });
      },
      websocket: {
        message(ws, message) {
          const msg = JSON.parse(String(message)) as {
            id: number;
            method: string;
            params?: Record<string, unknown>;
          };
          receivedMethods.push({ method: msg.method, params: msg.params });
          ws.send(JSON.stringify({ id: msg.id, result: {} }));
        },
      },
    });

    try {
      const wsUrl = `ws://127.0.0.1:${server.port}/devtools/page/1`;
      const scripts: BrowserScript[] = [
        {
          id: "s1",
          programSlug: "prog_1",
          projectId: "sub_1",
          name: "skip-timer",
          description: "Bypass wait screen",
          code: "window.__SKIP = true;",
          createdAt: "2026-12-24T20:00:00.000Z",
        },
      ];

      const count = await injectScriptsAndNavigate(wsUrl, "https://example.com/demo", scripts);
      expect(count).toBe(1);
      expect(receivedMethods.map((m) => m.method)).toEqual([
        "Page.enable",
        "Page.addScriptToEvaluateOnNewDocument",
        "Page.navigate",
      ]);
      expect(receivedMethods[1]?.params?.source).toBe("window.__SKIP = true;");
      expect(receivedMethods[2]?.params?.url).toBe("https://example.com/demo");
    } finally {
      server.stop(true);
    }
  });
});

describe("runner/browser-scripts", () => {
  test("persists, lists, removes, and clears ACP-authored browser scripts", async () => {
    const dir = await makeTempDir();
    const dbPath = path.join(dir, "audits.db");

    const store1 = createSqliteBrowserScriptStore(dbPath);
    store1.save({
      id: "s1",
      programSlug: "prog_1",
      projectId: "sub_1",
      name: "helper-1",
      description: "First helper",
      matchUrl: "https://example.com/*",
      code: "console.log(1);",
      createdAt: "2026-12-24T20:00:00.000Z",
    });
    store1.save({
      id: "s2",
      programSlug: "prog_1",
      projectId: "sub_1",
      name: "helper-2",
      description: "Second helper",
      code: "console.log(2);",
      createdAt: "2026-12-24T20:01:00.000Z",
    });
    store1.close();

    const store2 = createSqliteBrowserScriptStore(dbPath);
    expect(store2.list("prog_1", "sub_1").map((s) => s.name)).toEqual(["helper-1", "helper-2"]);
    expect(store2.remove("s1")).toBe(true);
    expect(store2.list("prog_1", "sub_1").map((s) => s.name)).toEqual(["helper-2"]);
    expect(store2.clearProject("prog_1", "sub_1")).toBe(1);
    expect(store2.list("prog_1", "sub_1")).toEqual([]);
    store2.close();
  });
});
