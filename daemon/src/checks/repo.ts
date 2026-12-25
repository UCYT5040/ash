import { createHash, randomBytes } from "node:crypto";
import { mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { getRepoCacheDir } from "../config/paths";
import type { GitCommandOptions, GitCommandResult, RepoHandle } from "./types";

export class RepoError extends Error {
  readonly code: string;
  readonly exitCode: number;

  constructor(message: string, code = "REPO_ERROR", exitCode = 1, options?: ErrorOptions) {
    super(message, options);
    this.name = "RepoError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

function getSafeGitEnv(): Record<string, string | undefined> {
  return {
    ...process.env,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "echo",
    LC_ALL: "C",
  };
}

export async function runGit(
  args: readonly string[],
  options: GitCommandOptions & { cwd?: string } = {},
): Promise<GitCommandResult> {
  const throwOnError = options.throwOnError ?? true;
  const cmd = [
    "git",
    "-c",
    "core.hooksPath=/dev/null",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "credential.helper=",
    ...args,
  ];

  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(cmd, {
      cwd: options.cwd,
      env: getSafeGitEnv(),
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch (err) {
    throw new RepoError(
      `Failed to invoke git: ${err instanceof Error ? err.message : String(err)}`,
      "GIT_UNAVAILABLE",
      1,
      { cause: err },
    );
  }

  const onAbort = () => {
    try {
      proc.kill();
    } catch {
      // Process may have already exited.
    }
  };

  if (options.signal) {
    if (options.signal.aborted) {
      onAbort();
      throw new RepoError("Git command aborted.", "GIT_ABORTED");
    }
    options.signal.addEventListener("abort", onAbort, { once: true });
  }

  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      proc.stdout ? new Response(proc.stdout as ReadableStream<Uint8Array>).text() : Promise.resolve(""),
      proc.stderr ? new Response(proc.stderr as ReadableStream<Uint8Array>).text() : Promise.resolve(""),
      proc.exited,
    ]);

    if (options.signal?.aborted) {
      throw new RepoError("Git command aborted.", "GIT_ABORTED");
    }

    if (throwOnError && exitCode !== 0) {
      const detail = stderr.trim() || stdout.trim() || `exit code ${exitCode}`;
      throw new RepoError(`git ${args[0] ?? ""} failed: ${detail}`);
    }

    return { exitCode, stdout, stderr };
  } finally {
    if (options.signal) {
      options.signal.removeEventListener("abort", onAbort);
    }
  }
}

export async function getGitVersion(): Promise<string | null> {
  try {
    const result = await runGit(["--version"], { throwOnError: false });
    if (result.exitCode !== 0) {
      return null;
    }
    return result.stdout.trim() || null;
  } catch {
    return null;
  }
}

export function sanitizeGitUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    throw new RepoError("Repository URL cannot be empty.", "INVALID_REPO_URL");
  }
  if (trimmed.startsWith("-")) {
    throw new RepoError(`Invalid repository URL "${rawUrl}".`, "INVALID_REPO_URL");
  }
  if (/[\r\n\0]/.test(trimmed)) {
    throw new RepoError("Repository URL contains invalid control characters.", "INVALID_REPO_URL");
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    throw new RepoError(`Invalid repository URL "${rawUrl}".`, "INVALID_REPO_URL", 1, { cause: err });
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new RepoError(
      `Unsupported repository URL protocol "${parsed.protocol}". Only http:// and https:// are allowed.`,
      "INVALID_REPO_URL",
    );
  }

  return parsed.toString();
}

export function repoCacheKey(rawUrl: string): string {
  const normalized = sanitizeGitUrl(rawUrl);
  const parsed = new URL(normalized);
  const cleanPath = parsed.pathname.replace(/\/+$/, "").replace(/\.git$/i, "");
  const canonical = `${parsed.origin.toLowerCase()}${cleanPath}`;
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

function resolveInsideRepo(repoRoot: string, relativePath: string): string {
  if (relativePath.includes("\0")) {
    throw new RepoError(`Invalid path "${relativePath}".`, "INVALID_PATH");
  }
  const resolvedRoot = path.resolve(repoRoot);
  const resolvedTarget = path.resolve(resolvedRoot, relativePath);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new RepoError(`Path "${relativePath}" escapes repository root.`, "INVALID_PATH");
  }
  return resolvedTarget;
}

export function createRepoHandle(repoPath: string, url: string, commitSha: string): RepoHandle {
  const resolvedRoot = path.resolve(repoPath);
  let cachedFilesPromise: Promise<string[]> | null = null;
  return {
    path: resolvedRoot,
    url,
    commitSha,
    git: (args, options) => runGit(args, { ...options, cwd: resolvedRoot }),
    async hasFile(relativePath) {
      const target = resolveInsideRepo(resolvedRoot, relativePath);
      try {
        const info = await stat(target);
        return info.isFile();
      } catch {
        return false;
      }
    },
    async readFile(relativePath) {
      const target = resolveInsideRepo(resolvedRoot, relativePath);
      return await readFile(target, "utf8");
    },
    async listFiles(options) {
      if (!cachedFilesPromise) {
        cachedFilesPromise = runGit(["ls-files", "-z"], {
          cwd: resolvedRoot,
          signal: options?.signal,
        })
          .then((result) =>
            result.stdout ? result.stdout.split("\0").filter((entry) => entry.length > 0) : [],
          )
          .catch((err) => {
            cachedFilesPromise = null;
            throw err;
          });
      }
      return [...(await cachedFilesPromise)];
    },
  };
}

async function resolveDefaultHeadRef(repoPath: string, signal?: AbortSignal): Promise<string | null> {
  const sym = await runGit(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], {
    cwd: repoPath,
    signal,
    throwOnError: false,
  });
  if (sym.exitCode === 0 && sym.stdout.trim().length > 0) {
    return sym.stdout.trim();
  }

  await runGit(["remote", "set-head", "origin", "-a"], {
    cwd: repoPath,
    signal,
    throwOnError: false,
  });

  const retry = await runGit(["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], {
    cwd: repoPath,
    signal,
    throwOnError: false,
  });
  if (retry.exitCode === 0 && retry.stdout.trim().length > 0) {
    return retry.stdout.trim();
  }

  for (const candidate of ["origin/main", "origin/master"]) {
    const check = await runGit(["rev-parse", "--verify", candidate], {
      cwd: repoPath,
      signal,
      throwOnError: false,
    });
    if (check.exitCode === 0) {
      return candidate;
    }
  }

  return null;
}

export async function openLocalRepo(localPath: string, signal?: AbortSignal): Promise<RepoHandle> {
  const resolved = path.resolve(localPath);
  const top = await runGit(["rev-parse", "--show-toplevel"], { cwd: resolved, signal });
  const root = top.stdout.trim() || resolved;

  const rev = await runGit(["rev-parse", "HEAD"], { cwd: root, signal, throwOnError: false });
  const commitSha = rev.exitCode === 0 ? rev.stdout.trim() : "";

  const origin = await runGit(["remote", "get-url", "origin"], {
    cwd: root,
    signal,
    throwOnError: false,
  });
  const url = origin.exitCode === 0 && origin.stdout.trim() ? origin.stdout.trim() : root;

  return createRepoHandle(root, url, commitSha);
}

export interface EnsureRepoOptions {
  cacheDir?: string;
  fetch?: boolean;
  signal?: AbortSignal;
}

export async function ensureRepoCloned(
  rawUrl: string,
  options: EnsureRepoOptions = {},
): Promise<RepoHandle> {
  const url = sanitizeGitUrl(rawUrl);
  const cacheDir = options.cacheDir ?? getRepoCacheDir();
  const key = repoCacheKey(url);
  const targetDir = path.join(cacheDir, key);
  const shouldFetch = options.fetch ?? true;

  await mkdir(cacheDir, { recursive: true });

  const gitDirExists = await stat(path.join(targetDir, ".git"))
    .then((info) => info.isDirectory())
    .catch(() => false);

  if (!gitDirExists) {
    const tmpDir = path.join(cacheDir, `.${key}.${randomBytes(6).toString("hex")}.tmp`);
    try {
      await runGit(["clone", "--", url, tmpDir], { signal: options.signal });
      try {
        await rename(tmpDir, targetDir);
      } catch {
        // Another concurrent invocation may have finished populating targetDir first.
        const existsNow = await stat(path.join(targetDir, ".git"))
          .then((info) => info.isDirectory())
          .catch(() => false);
        if (!existsNow) {
          throw new RepoError(`Failed to move cloned repository into cache at ${targetDir}.`);
        }
        await rm(tmpDir, { recursive: true, force: true });
      }
    } catch (err) {
      await rm(tmpDir, { recursive: true, force: true });
      throw err;
    }
  } else if (shouldFetch) {
    await runGit(["remote", "set-url", "origin", "--", url], {
      cwd: targetDir,
      signal: options.signal,
    });
    await runGit(["fetch", "--prune", "origin"], {
      cwd: targetDir,
      signal: options.signal,
    });
    const defaultRef = await resolveDefaultHeadRef(targetDir, options.signal);
    if (defaultRef) {
      await runGit(["checkout", "--force", "--detach", defaultRef], {
        cwd: targetDir,
        signal: options.signal,
      });
    }
  }

  const head = await runGit(["rev-parse", "HEAD"], {
    cwd: targetDir,
    signal: options.signal,
    throwOnError: false,
  });
  const commitSha = head.exitCode === 0 ? head.stdout.trim() : "";

  return createRepoHandle(targetDir, url, commitSha);
}
