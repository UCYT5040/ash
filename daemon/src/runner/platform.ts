import { readFileSync } from "node:fs";
import { RunnerError, shellQuotePosix } from "./types";

export interface PlatformEnvironment {
  os: "linux" | "darwin" | "win32";
  isWsl: boolean;
  terminal: string | null;
  clipboard: string | null;
  browserOpener: string | null;
}

const LINUX_TERMINALS = [
  "ptyxis",
  "gnome-terminal",
  "konsole",
  "kitty",
  "alacritty",
  "wezterm",
  "xterm",
];

function defaultCommandExists(cmd: string): boolean {
  return Bun.which(cmd) !== null;
}

export function detectIsWsl(
  env: NodeJS.ProcessEnv = process.env,
  procVersion?: string,
): boolean {
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) {
    return true;
  }
  let text = procVersion;
  if (text === undefined && process.platform === "linux") {
    try {
      text = readFileSync("/proc/version", "utf8");
    } catch {
      return false;
    }
  }
  return typeof text === "string" && /microsoft/i.test(text);
}

export function detectEnvironment(options: {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  procVersion?: string;
  commandExists?: (cmd: string) => boolean;
  preferredTerminal?: string;
} = {}): PlatformEnvironment {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const exists = options.commandExists ?? defaultCommandExists;
  const isWsl = platform === "linux" && detectIsWsl(env, options.procVersion);

  const osKind: PlatformEnvironment["os"] =
    platform === "win32" ? "win32" : platform === "darwin" ? "darwin" : "linux";

  let terminal: string | null = null;
  if (options.preferredTerminal && exists(options.preferredTerminal)) {
    terminal = options.preferredTerminal;
  } else if (osKind === "win32" || isWsl) {
    if (exists("wt.exe")) terminal = "wt.exe";
    else if (exists("cmd.exe")) terminal = "cmd.exe";
    else if (isWsl) {
      terminal = LINUX_TERMINALS.find((t) => exists(t)) ?? null;
    }
  } else if (osKind === "darwin") {
    terminal = "open";
  } else {
    const envTerm = env.TERMINAL?.trim();
    if (envTerm && exists(envTerm)) {
      terminal = envTerm;
    } else {
      terminal = LINUX_TERMINALS.find((t) => exists(t)) ?? null;
    }
  }

  let clipboard: string | null = null;
  if (osKind === "win32" || isWsl) {
    clipboard = exists("clip.exe") ? "clip.exe" : null;
  } else if (osKind === "darwin") {
    clipboard = exists("pbcopy") ? "pbcopy" : null;
  } else {
    clipboard = ["wl-copy", "xclip", "xsel"].find((c) => exists(c)) ?? null;
  }

  let browserOpener: string | null = null;
  if (osKind === "win32") {
    browserOpener = "cmd.exe";
  } else if (isWsl) {
    browserOpener = exists("wslview") ? "wslview" : exists("cmd.exe") ? "cmd.exe" : exists("xdg-open") ? "xdg-open" : null;
  } else if (osKind === "darwin") {
    browserOpener = "open";
  } else {
    browserOpener = exists("xdg-open") ? "xdg-open" : null;
  }

  return { os: osKind, isWsl, terminal, clipboard, browserOpener };
}

export interface BuildTerminalArgsOptions {
  title?: string;
  keepOpen?: boolean;
  cwd?: string;
}

export function buildTerminalSpawnArgs(
  terminal: string,
  command: readonly string[] | null,
  options: BuildTerminalArgsOptions = {},
): string[] {
  const keepOpen = options.keepOpen ?? true;
  const baseName = terminal.split(/[\\/]/).pop()?.toLowerCase() ?? terminal.toLowerCase();

  // Windows Terminal / cmd.exe (native Windows or WSL interop)
  if (baseName === "wt.exe" || baseName === "wt") {
    if (!command || command.length === 0) {
      return [terminal];
    }
    if (keepOpen) {
      const inner = `${command.map(shellQuotePosix).join(" ")}; echo; printf 'Press Enter to close... '; read -r _`;
      return [terminal, "wsl.exe", "sh", "-lc", inner];
    }
    return [terminal, "wsl.exe", ...command];
  }

  if (baseName === "cmd.exe" || baseName === "cmd") {
    if (!command || command.length === 0) {
      return [terminal, "/c", "start", "cmd.exe"];
    }
    return [terminal, "/c", "start", "cmd.exe", keepOpen ? "/k" : "/c", ...command];
  }

  const wrappedPosix =
    command && command.length > 0
      ? keepOpen
        ? [
            "sh",
            "-lc",
            `${command.map(shellQuotePosix).join(" ")}; echo; printf 'Press Enter to close... '; read -r _`,
          ]
        : [...command]
      : ["sh", "-l"];

  switch (baseName) {
    case "ptyxis":
      return [
        terminal,
        "--new-window",
        ...(options.title ? ["--title", options.title] : []),
        ...(options.cwd ? ["-d", options.cwd] : []),
        "--",
        ...wrappedPosix,
      ];
    case "gnome-terminal":
      return [
        terminal,
        ...(options.title ? ["--title", options.title] : []),
        ...(options.cwd ? ["--working-directory", options.cwd] : []),
        "--",
        ...wrappedPosix,
      ];
    case "konsole":
      return [
        terminal,
        ...(options.cwd ? ["--workdir", options.cwd] : []),
        "-e",
        ...wrappedPosix,
      ];
    case "wezterm":
      return [
        terminal,
        "start",
        ...(options.cwd ? ["--cwd", options.cwd] : []),
        "--",
        ...wrappedPosix,
      ];
    case "kitty":
    case "alacritty":
    case "xterm":
    default:
      return [terminal, "-e", ...wrappedPosix];
  }
}

export async function copyToClipboard(
  text: string,
  env: PlatformEnvironment = detectEnvironment(),
): Promise<boolean> {
  if (!env.clipboard) {
    return false;
  }

  let cmd: string[];
  switch (env.clipboard) {
    case "xclip":
      cmd = ["xclip", "-selection", "clipboard"];
      break;
    case "xsel":
      cmd = ["xsel", "--clipboard", "--input"];
      break;
    default:
      cmd = [env.clipboard];
      break;
  }

  try {
    const proc = Bun.spawn(cmd, {
      stdin: "pipe",
      stdout: "ignore",
      stderr: "ignore",
    });
    proc.stdin.write(text);
    proc.stdin.end();
    const exitCode = await proc.exited;
    return exitCode === 0;
  } catch {
    return false;
  }
}

export function validateHttpUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch (err) {
    throw new RunnerError(`Invalid URL "${rawUrl}".`, "INVALID_URL", 2, { cause: err });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new RunnerError(
      `Refusing to open non-HTTP(S) URL "${rawUrl}" (got protocol "${parsed.protocol}").`,
      "INVALID_URL",
      2,
    );
  }
  return parsed.toString();
}

export async function openUrlInBrowser(
  rawUrl: string,
  env: PlatformEnvironment = detectEnvironment(),
): Promise<void> {
  const url = validateHttpUrl(rawUrl);
  if (!env.browserOpener) {
    throw new RunnerError(
      `No browser opener found on this system. Open manually: ${url}`,
      "NO_BROWSER_OPENER",
    );
  }

  const cmd =
    env.browserOpener === "cmd.exe"
      ? ["cmd.exe", "/c", "start", "", url]
      : [env.browserOpener, url];

  const proc = Bun.spawn(cmd, {
    stdin: "ignore",
    stdout: "ignore",
    stderr: "ignore",
  });
  proc.unref();
}
