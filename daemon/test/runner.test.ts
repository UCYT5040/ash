import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_BINARY_IMAGE } from "../src/config/store";
import {
  buildContainerRunArgs,
  createScratchCopy,
  selectContainerImage,
} from "../src/runner/container";
import { HostCommandRunner } from "../src/runner/host";
import { resolveCommandRunner } from "../src/runner/resolve";
import { RunnerError } from "../src/runner/types";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ash-runner-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("runner/container", () => {
  test("selectContainerImage honors explicit > config > registry URL > binary default", () => {
    expect(selectContainerImage({})).toBe(DEFAULT_BINARY_IMAGE);
    expect(selectContainerImage({ demoUrl: "https://pypi.org/project/foo/" })).toBe(
      "python:3.12-slim",
    );
    expect(selectContainerImage({ demoUrl: "https://www.npmjs.com/package/bar" })).toBe(
      "node:22-slim",
    );
    expect(selectContainerImage({ demoUrl: "https://crates.io/crates/baz" })).toBe(
      "rust:1-slim",
    );
    expect(selectContainerImage({ demoUrl: "https://pkg.go.dev/example.com/x" })).toBe(
      "golang:1.24",
    );
    expect(
      selectContainerImage({
        configDefaultImage: "alpine:3.20",
        demoUrl: "https://pypi.org/project/foo/",
      }),
    ).toBe("alpine:3.20");
    expect(
      selectContainerImage({
        explicitImage: "custom:1",
        configDefaultImage: "alpine:3.20",
        demoUrl: "https://pypi.org/project/foo/",
      }),
    ).toBe("custom:1");
  });

  test("buildContainerRunArgs applies hardening flags, loopback ports, and keep-id for podman", () => {
    const podmanArgs = buildContainerRunArgs({
      backend: "podman",
      containerName: "ash-test",
      scratchDir: "/tmp/scratch",
      image: "debian:bookworm-slim",
      command: ["./app", "--help"],
      interactive: true,
      ports: [3000],
      env: { FOO: "bar" },
    });

    expect(podmanArgs).toContain("--cap-drop=ALL");
    expect(podmanArgs).toContain("--security-opt=no-new-privileges");
    expect(podmanArgs).toContain("--userns=keep-id");
    expect(podmanArgs).toContain("--network=bridge");
    expect(podmanArgs).toContain("127.0.0.1:3000:3000");
    expect(podmanArgs).toContain("-it");
    expect(podmanArgs).toContain("/tmp/scratch:/workspace:rw,Z");
    expect(podmanArgs).toContain("FOO=bar");
    expect(podmanArgs.slice(-3)).toEqual(["debian:bookworm-slim", "./app", "--help"]);

    const dockerNoNet = buildContainerRunArgs({
      backend: "docker",
      containerName: "ash-docker",
      scratchDir: "/tmp/scratch",
      image: "debian:bookworm-slim",
      command: "./app",
    });
    expect(dockerNoNet).toContain("--network=none");
    expect(dockerNoNet).not.toContain("--userns=keep-id");
  });

  test("createScratchCopy copies files while skipping .git", async () => {
    const src = await makeTempDir();
    const scratchRoot = await makeTempDir();
    await writeFile(path.join(src, "hello.txt"), "hi", "utf8");
    await Bun.write(path.join(src, ".git", "HEAD"), "ref: refs/heads/main\n");

    const copy = await createScratchCopy(src, scratchRoot);
    expect(await Bun.file(path.join(copy, "hello.txt")).text()).toBe("hi");
    expect(await Bun.file(path.join(copy, ".git", "HEAD")).exists()).toBe(false);
  });
});

describe("runner/resolve", () => {
  test("prefers podman > docker and refuses implicit host fallback", () => {
    const both = resolveCommandRunner({
      which: (cmd) => (cmd === "podman" || cmd === "docker" ? `/usr/bin/${cmd}` : null),
    });
    expect(both.backend).toBe("podman");

    const dockerOnly = resolveCommandRunner({
      which: (cmd) => (cmd === "docker" ? "/usr/bin/docker" : null),
    });
    expect(dockerOnly.backend).toBe("docker");

    expect(() => resolveCommandRunner({ which: () => null })).toThrow(RunnerError);

    const explicitHost = resolveCommandRunner({
      backendOverride: "host",
      which: () => null,
    });
    expect(explicitHost.backend).toBe("host");
  });
});

describe("runner/host", () => {
  test("exec captures stdout, truncates over maxOutputBytes, and enforces timeout", async () => {
    const dir = await makeTempDir();
    const host = new HostCommandRunner();

    const ok = await host.exec({
      command: ["echo", "hello world"],
      cwd: dir,
    });
    expect(ok.exitCode).toBe(0);
    expect(ok.stdout.trim()).toBe("hello world");
    expect(ok.truncated).toBe(false);

    const trunc = await host.exec({
      command: "printf '0123456789abcdef'",
      cwd: dir,
      maxOutputBytes: 6,
    });
    expect(trunc.stdout).toBe("012345");
    expect(trunc.truncated).toBe(true);

    await expect(
      host.exec({
        command: "sleep 2",
        cwd: dir,
        timeoutMs: 50,
      }),
    ).rejects.toThrow("timed out");
  });
});
