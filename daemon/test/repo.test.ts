import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  getGitVersion,
  openLocalRepo,
  repoCacheKey,
  RepoError,
  runGit,
  sanitizeGitUrl,
} from "../src/checks/repo";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ash-repo-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("checks/repo", () => {
  test("getGitVersion detects installed git binary", async () => {
    const version = await getGitVersion();
    expect(version).toContain("git version");
  });

  test("sanitizeGitUrl allows http(s) and rejects unsafe protocols/inputs", () => {
    expect(sanitizeGitUrl("https://github.com/hackclub/ari")).toBe(
      "https://github.com/hackclub/ari",
    );
    expect(() => sanitizeGitUrl("file:///etc/passwd")).toThrow(RepoError);
    expect(() => sanitizeGitUrl("ext::sh -c id")).toThrow(RepoError);
    expect(() => sanitizeGitUrl("--upload-pack=evil")).toThrow(RepoError);
    expect(() => sanitizeGitUrl("   ")).toThrow(RepoError);
  });

  test("repoCacheKey normalizes trailing slash, .git suffix, and origin case", () => {
    const a = repoCacheKey("https://github.com/hackclub/ari");
    const b = repoCacheKey("https://GITHUB.COM/hackclub/ari.git/");
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{16}$/);
  });

  test("openLocalRepo exposes commitSha, file helpers, and blocks path traversal", async () => {
    const dir = await makeTempDir();
    await runGit(["init", "-b", "main"], { cwd: dir });
    await runGit(["config", "user.email", "test@example.com"], { cwd: dir });
    await runGit(["config", "user.name", "Tester"], { cwd: dir });
    await writeFile(path.join(dir, "README.md"), "# Hello Ash\n", "utf8");
    await runGit(["add", "README.md"], { cwd: dir });
    await runGit(["commit", "-m", "init"], { cwd: dir });

    const repo = await openLocalRepo(dir);
    expect(repo.commitSha).toMatch(/^[0-9a-f]{40}$/);
    expect(await repo.hasFile("README.md")).toBe(true);
    expect(await repo.hasFile("missing.txt")).toBe(false);
    expect(await repo.readFile("README.md")).toBe("# Hello Ash\n");
    const firstList = await repo.listFiles();
    expect(firstList).toEqual(["README.md"]);
    firstList.push("mutated.ts");
    expect(await repo.listFiles()).toEqual(["README.md"]);

    await expect(repo.hasFile("../outside")).rejects.toThrow(RepoError);
    await expect(repo.readFile("../outside")).rejects.toThrow(RepoError);
  });
});
