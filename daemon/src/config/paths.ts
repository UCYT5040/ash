import os from "node:os";
import path from "node:path";

export const APP_NAME = "ash";

export interface PathOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
}

export function getConfigDir(options: PathOptions = {}): string {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const homeDir = options.homeDir ?? os.homedir();

  if (platform === "win32") {
    const appData = env.APPDATA || path.win32.join(homeDir, "AppData", "Roaming");
    return path.win32.join(appData, APP_NAME);
  }

  if (platform === "darwin") {
    return path.posix.join(homeDir, "Library", "Application Support", APP_NAME);
  }

  const xdgConfigHome = env.XDG_CONFIG_HOME || path.posix.join(homeDir, ".config");
  return path.posix.join(xdgConfigHome, APP_NAME);
}

export function getConfigPath(override?: string, options: PathOptions = {}): string {
  if (override && override.trim().length > 0) {
    return path.resolve(override);
  }
  const platform = options.platform ?? process.platform;
  const join = platform === "win32" ? path.win32.join : path.posix.join;
  return join(getConfigDir(options), "config.json");
}

export function getCredentialsFilePath(configDir?: string, options: PathOptions = {}): string {
  const platform = options.platform ?? process.platform;
  const join = platform === "win32" ? path.win32.join : path.posix.join;
  const dir = configDir ?? getConfigDir(options);
  return join(dir, "credentials.json");
}
