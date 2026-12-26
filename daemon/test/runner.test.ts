import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DEFAULT_BINARY_IMAGE } from "../src/config/store";
import {
  buildContainerRunArgs,
  buildGuiContainerfile,
  createScratchCopy,
  guiImageTag,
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

  test("selectContainerImage infers runtime image from command and repo files", async () => {
    expect(selectContainerImage({ command: "python main.py" })).toBe("python:3.12-slim");
    expect(selectContainerImage({ command: "pip install pygame && python3 main.py" })).toBe(
      "python:3.12-slim",
    );
    expect(selectContainerImage({ command: "bun run dev" })).toBe("oven/bun:latest");
    expect(selectContainerImage({ command: "npm start" })).toBe("node:22-slim");
    expect(selectContainerImage({ command: "cargo run" })).toBe("rust:1-slim");
    expect(selectContainerImage({ command: "go run ." })).toBe("golang:1.24");

    const pyDir = await makeTempDir();
    await writeFile(path.join(pyDir, "main.py"), "print('hi')\n");
    expect(selectContainerImage({ cwd: pyDir, demoUrl: "https://github.com/a/b/releases" })).toBe(
      "python:3.12-slim",
    );

    const bunDir = await makeTempDir();
    await writeFile(path.join(bunDir, "bun.lock"), "");
    expect(selectContainerImage({ cwd: bunDir })).toBe("oven/bun:latest");

    const nodeDir = await makeTempDir();
    await writeFile(path.join(nodeDir, "package.json"), "{}");
    expect(selectContainerImage({ cwd: nodeDir })).toBe("node:22-slim");
  });

  test("buildContainerRunArgs forwards Wayland/X11/DRI/audio sockets when gui is true", () => {
    const existing = new Set([
      "/run/user/1000/wayland-0",
      "/tmp/.X11-unix",
      "/home/test/.Xauthority",
      "/dev/dri",
      "/run/user/1000/pulse/native",
    ]);
    const args = buildContainerRunArgs({
      backend: "podman",
      containerName: "ash-gui",
      scratchDir: "/tmp/scratch",
      image: "python:3.12-slim",
      command: "python3 main.py",
      gui: true,
      hostEnv: {
        WAYLAND_DISPLAY: "wayland-0",
        XDG_RUNTIME_DIR: "/run/user/1000",
        DISPLAY: ":0",
        XAUTHORITY: "/home/test/.Xauthority",
      },
      pathExists: (p) => existing.has(p),
    });

    expect(args).toContain("--security-opt=label=disable");
    expect(args).toContain("/run/user/1000/wayland-0:/tmp/wayland-0:ro");
    expect(args).toContain("WAYLAND_DISPLAY=wayland-0");
    expect(args).toContain("XDG_RUNTIME_DIR=/tmp");
    expect(args).toContain("/tmp/.X11-unix:/tmp/.X11-unix:ro");
    expect(args).toContain("DISPLAY=:0");
    expect(args).toContain("/home/test/.Xauthority:/tmp/.Xauthority:ro");
    expect(args).toContain("XAUTHORITY=/tmp/.Xauthority");
    expect(args).toContain("--device");
    expect(args).toContain("/dev/dri");
    expect(args).toContain("LIBGL_ALWAYS_SOFTWARE=1");
    expect(args).toContain("/run/user/1000/pulse/native:/tmp/pulse-native:ro");
    expect(args).toContain("PULSE_SERVER=unix:/tmp/pulse-native");

    // Non-GUI runs do not get label=disable or display mounts.
    const headlessArgs = buildContainerRunArgs({
      backend: "podman",
      containerName: "ash-cli",
      scratchDir: "/tmp/scratch",
      image: "python:3.12-slim",
      command: "python3 -V",
      hostEnv: { DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-0", XDG_RUNTIME_DIR: "/run/user/1000" },
      pathExists: () => true,
    });
    expect(headlessArgs).not.toContain("--security-opt=label=disable");
    expect(headlessArgs).not.toContain("DISPLAY=:0");

    // Missing audio sockets fall back to SDL_AUDIODRIVER=dummy.
    const dummyAudioArgs = buildContainerRunArgs({
      backend: "docker",
      containerName: "ash-gui-noaudio",
      scratchDir: "/tmp/scratch",
      image: "python:3.12-slim",
      command: "python3 main.py",
      gui: true,
      hostEnv: { DISPLAY: ":0" },
      pathExists: (p) => p === "/tmp/.X11-unix",
    });
    expect(dummyAudioArgs).not.toContain("--security-opt=label=disable");
    expect(dummyAudioArgs).toContain("SDL_AUDIODRIVER=dummy");
  });

  test("guiImageTag and buildGuiContainerfile produce deterministic derived GUI image definitions", () => {
    const tag1 = guiImageTag("python:3.12-slim");
    const tag2 = guiImageTag("python:3.12-slim");
    const tagOther = guiImageTag("node:22-slim");
    expect(tag1).toBe(tag2);
    expect(tag1).not.toBe(tagOther);
    expect(tag1).toMatch(/^localhost\/ash-gui:/);

    const file = buildGuiContainerfile("python:3.12-slim");
    expect(file).toContain("FROM python:3.12-slim");
    expect(file).toContain("libwayland-client0");
    expect(file).toContain("libx11-6");
    expect(file).toContain("libasound2t64");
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
