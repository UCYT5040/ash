import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { getCacheDir } from "../config/paths";
import type { BrowserScript } from "./browser-scripts";
import { detectIsWsl, validateHttpUrl } from "./platform";
import { RunnerError } from "./types";

const CHROMIUM_CANDIDATES = [
  "google-chrome",
  "google-chrome-stable",
  "chromium",
  "chromium-browser",
];

const WSL_CHROME_PATHS = [
  "/mnt/c/Program Files/Google/Chrome/Application/chrome.exe",
  "/mnt/c/Program Files (x86)/Google/Chrome/Application/chrome.exe",
];

export interface FindChromiumOptions {
  preferred?: string;
  which?: (cmd: string) => string | null;
  fileExists?: (filePath: string) => boolean;
  isWsl?: boolean;
}

export function findChromiumBinary(options: FindChromiumOptions = {}): string | null {
  const which = options.which ?? ((cmd: string) => Bun.which(cmd));
  const fileExists = options.fileExists ?? existsSync;
  const isWsl = options.isWsl ?? detectIsWsl();

  if (options.preferred?.trim()) {
    const pref = options.preferred.trim();
    if (fileExists(pref)) return pref;
    const found = which(pref);
    if (found) return found;
  }

  for (const candidate of CHROMIUM_CANDIDATES) {
    const found = which(candidate);
    if (found) return found;
  }

  if (isWsl) {
    for (const winPath of WSL_CHROME_PATHS) {
      if (fileExists(winPath)) return winPath;
    }
  }

  return null;
}

export async function getChromiumVersion(binary: string): Promise<string | null> {
  try {
    const proc = Bun.spawn([binary, "--version"], { stdout: "pipe", stderr: "pipe" });
    const [stdout, exitCode] = await Promise.all([
      new Response(proc.stdout as ReadableStream<Uint8Array>).text(),
      proc.exited,
    ]);
    if (exitCode !== 0) return null;
    return stdout.trim() || null;
  } catch {
    return null;
  }
}

export function scriptMatchesUrl(script: Pick<BrowserScript, "matchUrl">, rawUrl: string): boolean {
  if (!script.matchUrl || !script.matchUrl.trim()) {
    return true;
  }
  const pattern = script.matchUrl.trim();
  if (!pattern.includes("*")) {
    return rawUrl.startsWith(pattern);
  }
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}`).test(rawUrl);
}

interface CdpPending {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class CdpClient {
  private readonly ws: WebSocket;
  private nextId = 1;
  private readonly pending = new Map<number, CdpPending>();
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;
    this.ws.addEventListener("message", (event) => {
      try {
        const text = typeof event.data === "string" ? event.data : String(event.data);
        const msg = JSON.parse(text) as {
          id?: number;
          result?: unknown;
          error?: { message?: string; code?: number };
        };
        if (typeof msg.id !== "number") return;
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) {
          entry.reject(new RunnerError(`CDP error: ${msg.error.message ?? JSON.stringify(msg.error)}`));
        } else {
          entry.resolve(msg.result);
        }
      } catch {
        // Ignore malformed events.
      }
    });

    this.ws.addEventListener("close", () => {
      this.closed = true;
      for (const entry of this.pending.values()) {
        clearTimeout(entry.timer);
        entry.reject(new RunnerError("CDP connection closed."));
      }
      this.pending.clear();
    });
  }

  static async connect(wsUrl: string, timeoutMs = 10_000): Promise<CdpClient> {
    return await new Promise<CdpClient>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        ws.close();
        reject(new RunnerError(`Timed out connecting to CDP at ${wsUrl}.`, "CDP_TIMEOUT"));
      }, timeoutMs);

      ws.addEventListener(
        "open",
        () => {
          clearTimeout(timer);
          resolve(new CdpClient(ws));
        },
        { once: true },
      );
      ws.addEventListener(
        "error",
        () => {
          clearTimeout(timer);
          reject(new RunnerError(`Failed to connect to CDP at ${wsUrl}.`, "CDP_ERROR"));
        },
        { once: true },
      );
    });
  }

  send(method: string, params?: Record<string, unknown>, timeoutMs = 10_000): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new RunnerError("CDP connection is already closed.", "CDP_CLOSED"));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new RunnerError(`CDP method "${method}" timed out after ${timeoutMs}ms.`, "CDP_TIMEOUT"));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, ...(params ? { params } : {}) }));
    });
  }

  close(): void {
    if (!this.closed) {
      this.closed = true;
      this.ws.close();
    }
  }
}

interface CdpTarget {
  id: string;
  type: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

async function waitForDevToolsPort(profileDir: string, timeoutMs = 10_000): Promise<number> {
  const portFile = path.join(profileDir, "DevToolsActivePort");
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    try {
      const text = await readFile(portFile, "utf8");
      const firstLine = text.split(/\r?\n/, 1)[0]?.trim() ?? "";
      const port = Number.parseInt(firstLine, 10);
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        return port;
      }
    } catch {
      // File not written yet.
    }
    await Bun.sleep(100);
  }

  throw new RunnerError(
    `Timed out waiting for Chrome DevToolsActivePort in ${profileDir}.`,
    "CDP_TIMEOUT",
  );
}

async function waitForPageTarget(port: number, timeoutMs = 10_000): Promise<CdpTarget> {
  const deadline = Date.now() + timeoutMs;
  const listUrl = `http://127.0.0.1:${port}/json/list`;

  while (Date.now() < deadline) {
    try {
      const res = await fetch(listUrl, { signal: AbortSignal.timeout(2000) });
      if (res.ok) {
        const targets = (await res.json()) as CdpTarget[];
        const page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page) {
          return page;
        }
      }
    } catch {
      // DevTools HTTP server may still be starting.
    }
    await Bun.sleep(100);
  }

  throw new RunnerError(`Timed out waiting for a page target on CDP port ${port}.`, "CDP_TIMEOUT");
}

export async function injectScriptsAndNavigate(
  pageWsUrl: string,
  url: string,
  scripts: readonly BrowserScript[],
): Promise<number> {
  const client = await CdpClient.connect(pageWsUrl);
  try {
    await client.send("Page.enable");
    for (const script of scripts) {
      await client.send("Page.addScriptToEvaluateOnNewDocument", {
        source: script.code,
      });
    }
    await client.send("Page.navigate", { url });
    return scripts.length;
  } finally {
    client.close();
  }
}

export interface LaunchControlledChromiumOptions {
  url: string;
  binary?: string;
  scripts?: readonly BrowserScript[];
  profileRoot?: string;
}

export interface ControlledChromiumHandle {
  pid: number;
  cdpPort: number;
  profileDir: string;
  injectedScripts: string[];
}

export async function launchControlledChromium(
  options: LaunchControlledChromiumOptions,
): Promise<ControlledChromiumHandle> {
  const url = validateHttpUrl(options.url);
  const binary = options.binary ?? findChromiumBinary();
  if (!binary) {
    throw new RunnerError(
      "Chrome or Chromium binary not found. Install Chrome/Chromium or set runner.chromiumPath in config.json.",
      "CHROMIUM_UNAVAILABLE",
    );
  }

  const profileRoot = options.profileRoot ?? path.join(getCacheDir(), "chromium");
  await mkdir(profileRoot, { recursive: true });
  const profileDir = path.join(profileRoot, `profile-${randomBytes(6).toString("hex")}`);
  await mkdir(profileDir, { recursive: true, mode: 0o700 });

  const matchingScripts = (options.scripts ?? []).filter((script) =>
    scriptMatchesUrl(script, url),
  );

  // Open about:blank first if scripts need to register before initial page load.
  const initialTargetUrl = matchingScripts.length > 0 ? "about:blank" : url;
  const proc = Bun.spawn(
    [
      binary,
      "--remote-debugging-port=0",
      "--remote-debugging-address=127.0.0.1",
      `--user-data-dir=${profileDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      initialTargetUrl,
    ],
    {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    },
  );
  proc.unref();

  try {
    const cdpPort = await waitForDevToolsPort(profileDir);
    if (matchingScripts.length > 0) {
      const target = await waitForPageTarget(cdpPort);
      await injectScriptsAndNavigate(target.webSocketDebuggerUrl!, url, matchingScripts);
    }

    return {
      pid: proc.pid,
      cdpPort,
      profileDir,
      injectedScripts: matchingScripts.map((s) => s.name),
    };
  } catch (err) {
    try {
      proc.kill();
    } catch {
      // ignore
    }
    await rm(profileDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

export async function stopControlledChromium(handle: {
  pid?: number | null;
  profileDir?: string | null;
}): Promise<void> {
  if (handle.pid && handle.pid > 0) {
    try {
      process.kill(handle.pid, "SIGTERM");
    } catch {
      // already exited
    }
  }
  if (handle.profileDir) {
    await rm(handle.profileDir, { recursive: true, force: true }).catch(() => {});
  }
}
