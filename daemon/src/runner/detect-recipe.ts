import type { AriProject, DemoRecipe } from "@ash/shared";
import type { RepoHandle } from "../checks/types";
import { classifyDemoUrl, type RegistryKind } from "./demo-url";

function registryCommands(registry: RegistryKind, packageName: string | null): {
  installCmd?: string;
  startCmd?: string;
  notes: string[];
} {
  if (!packageName) {
    return { notes: [`Package published on ${registry}.`] };
  }
  switch (registry) {
    case "pypi":
      return {
        installCmd: `pip install ${packageName}`,
        startCmd: packageName,
        notes: [`PyPI package "${packageName}"; executable name may differ from package name.`],
      };
    case "npm":
      return {
        installCmd: `npm install -g ${packageName}`,
        startCmd: `npx ${packageName}`,
        notes: [`npm package "${packageName}".`],
      };
    case "crates":
      return {
        installCmd: `cargo install ${packageName}`,
        startCmd: packageName,
        notes: [`crates.io crate "${packageName}"; binary name may differ from crate name.`],
      };
    case "go":
      return {
        installCmd: `go install ${packageName}@latest`,
        notes: [`Go module "${packageName}".`],
      };
  }
}

async function detectPackageJsonRecipe(repo: RepoHandle, files: ReadonlySet<string>): Promise<DemoRecipe | null> {
  if (!files.has("package.json")) {
    return null;
  }

  let pkg: {
    name?: unknown;
    bin?: unknown;
    scripts?: Record<string, unknown>;
  };
  try {
    pkg = JSON.parse(await repo.readFile("package.json"));
  } catch {
    return null;
  }

  const pm = files.has("bun.lock") || files.has("bun.lockb")
    ? "bun"
    : files.has("pnpm-lock.yaml")
      ? "pnpm"
      : files.has("yarn.lock")
        ? "yarn"
        : "npm";
  const installCmd = pm === "yarn" ? "yarn install" : `${pm} install`;
  const runPrefix = pm === "npm" ? "npm run" : `${pm} run`;

  if (pkg.bin) {
    const binName =
      typeof pkg.bin === "string"
        ? typeof pkg.name === "string"
          ? pkg.name
          : pkg.bin
        : typeof pkg.bin === "object" && pkg.bin !== null
          ? Object.keys(pkg.bin)[0]
          : undefined;
    if (binName) {
      return {
        kind: "local",
        source: "deterministic",
        confidence: "medium",
        launchMode: "terminal",
        installCmd,
        startCmd: binName,
        notes: [`Detected CLI bin "${binName}" in package.json.`],
      };
    }
  }

  const scripts = pkg.scripts ?? {};
  if (typeof scripts.dev === "string" && scripts.dev.trim().length > 0) {
    return {
      kind: "local",
      source: "deterministic",
      confidence: "medium",
      launchMode: "terminal",
      installCmd,
      startCmd: `${runPrefix} dev`,
      notes: [`Detected scripts.dev in package.json (${scripts.dev.trim()}).`],
    };
  }
  if (typeof scripts.start === "string" && scripts.start.trim().length > 0) {
    return {
      kind: "local",
      source: "deterministic",
      confidence: "medium",
      launchMode: "terminal",
      installCmd,
      startCmd: `${runPrefix} start`,
      notes: [`Detected scripts.start in package.json (${scripts.start.trim()}).`],
    };
  }

  return null;
}

async function detectPyprojectRecipe(repo: RepoHandle, files: ReadonlySet<string>): Promise<DemoRecipe | null> {
  if (!files.has("pyproject.toml")) {
    return null;
  }
  let text: string;
  try {
    text = await repo.readFile("pyproject.toml");
  } catch {
    return null;
  }

  const scriptsSection = text.match(/\[project\.scripts\]([\s\S]*?)(?:\n\[|$)/i);
  if (!scriptsSection?.[1]) {
    return null;
  }
  const firstEntry = scriptsSection[1].match(/^\s*([A-Za-z0-9._-]+)\s*=/m);
  if (!firstEntry?.[1]) {
    return null;
  }

  return {
    kind: "local",
    source: "deterministic",
    confidence: "medium",
    launchMode: "terminal",
    installCmd: "pip install .",
    startCmd: firstEntry[1],
    notes: [`Detected script "${firstEntry[1]}" in pyproject.toml [project.scripts].`],
  };
}

async function detectCargoRecipe(repo: RepoHandle, files: ReadonlySet<string>): Promise<DemoRecipe | null> {
  if (!files.has("Cargo.toml")) {
    return null;
  }
  let text: string;
  try {
    text = await repo.readFile("Cargo.toml");
  } catch {
    return null;
  }

  const binSection = text.match(/\[\[bin\]\]([\s\S]*?)(?:\n\[|$)/i);
  const binName = binSection?.[1]?.match(/^\s*name\s*=\s*"([^"]+)"/m)?.[1];
  const pkgSection = text.match(/\[package\]([\s\S]*?)(?:\n\[|$)/i);
  const pkgName = pkgSection?.[1]?.match(/^\s*name\s*=\s*"([^"]+)"/m)?.[1];
  const hasMainRs = files.has("src/main.rs");

  if (!binName && !hasMainRs) {
    return null;
  }

  const name = binName ?? pkgName;
  return {
    kind: "local",
    source: "deterministic",
    confidence: "medium",
    launchMode: "terminal",
    buildCmd: "cargo build --release",
    startCmd: binName ? `cargo run --bin ${binName}` : "cargo run",
    notes: [
      name
        ? `Detected Rust binary "${name}" in Cargo.toml.`
        : "Detected Rust binary crate (src/main.rs).",
    ],
  };
}

async function detectRepoRecipe(repo: RepoHandle): Promise<DemoRecipe | null> {
  const fileList = await repo.listFiles();
  const files = new Set(fileList);

  const pkgRecipe = await detectPackageJsonRecipe(repo, files);
  if (pkgRecipe) {
    return pkgRecipe;
  }

  // Static website: root index.html without a Node dev/start script.
  if (files.has("index.html")) {
    return {
      kind: "local",
      source: "deterministic",
      confidence: "high",
      launchMode: "browser",
      url: "http://127.0.0.1:8000",
      port: 8000,
      startCmd: "python3 -m http.server 8000 --bind 127.0.0.1",
      notes: ["Detected static site (root index.html)."],
    };
  }

  const pyRecipe = await detectPyprojectRecipe(repo, files);
  if (pyRecipe) {
    return pyRecipe;
  }

  const cargoRecipe = await detectCargoRecipe(repo, files);
  if (cargoRecipe) {
    return cargoRecipe;
  }

  return null;
}

export interface DetectDemoRecipeOptions {
  project: AriProject;
  repo?: RepoHandle | null;
}

export async function detectDemoRecipe(
  options: DetectDemoRecipeOptions,
): Promise<DemoRecipe | null> {
  const { project, repo } = options;
  const demoUrl = project.ship.demoUrl?.trim();
  let videoFallbackUrl: string | null = null;

  if (demoUrl) {
    const classified = classifyDemoUrl(demoUrl, { repoUrl: project.ship.repoUrl });
    if (classified.kind === "disallowed" || classified.kind === "invalid") {
      // Disallowed hosts return null so `demo-host` remains the blocker and ACP never treats them as ready.
      return null;
    }
    if (classified.kind === "web") {
      return {
        kind: "live-url",
        source: "deterministic",
        confidence: "high",
        launchMode: "browser",
        url: classified.url,
        notes: ["Detected accepted live web demo URL."],
      };
    }
    if (classified.kind === "registry") {
      const cmds = registryCommands(classified.registry, classified.packageName);
      return {
        kind: "local",
        source: "deterministic",
        confidence: "medium",
        launchMode: "terminal",
        url: classified.url,
        ...(cmds.installCmd ? { installCmd: cmds.installCmd } : {}),
        ...(cmds.startCmd ? { startCmd: cmds.startCmd } : {}),
        notes: cmds.notes,
      };
    }
    if (classified.kind === "github-release" || classified.kind === "binary") {
      const notes = [
        classified.kind === "github-release"
          ? "Detected GitHub Release download URL."
          : `Detected direct binary download (${classified.ext}).`,
      ];
      if (classified.isWindowsExe) {
        notes.push("Windows executable detected; consider running with --sandbox bottles on Linux.");
      }
      return {
        kind: "local",
        source: "deterministic",
        confidence: "low",
        launchMode: classified.isWindowsExe ? "gui" : "terminal",
        url: classified.url,
        notes,
      };
    }
    if (classified.kind === "video") {
      videoFallbackUrl = classified.url;
    }
  }

  if (repo) {
    const repoRecipe = await detectRepoRecipe(repo);
    if (repoRecipe) {
      return repoRecipe;
    }
  }

  if (!videoFallbackUrl) {
    for (const clip of project.evidence.clips) {
      const clipUrl = clip.url?.trim();
      if (!clipUrl) continue;
      const classified = classifyDemoUrl(clipUrl);
      if (classified.kind === "video") {
        videoFallbackUrl = classified.url;
        break;
      }
    }
  }

  if (videoFallbackUrl) {
    return {
      kind: "other",
      source: "deterministic",
      confidence: "low",
      launchMode: "browser",
      url: videoFallbackUrl,
      notes: ["Demo video only."],
    };
  }

  return null;
}

export function formatDemoRecipeForAcp(recipe: DemoRecipe | null): string {
  if (!recipe) {
    return "No demo recipe was statically detected. Determine how to run or preview this project and submit it via set_demo_recipe.";
  }

  const lines: string[] = [
    `Static detection already found a demo recipe (confidence: ${recipe.confidence ?? "medium"}, source: ${recipe.source}):`,
    `- kind: ${recipe.kind}`,
    ...(recipe.launchMode ? [`- launchMode: ${recipe.launchMode}`] : []),
    ...(recipe.url ? [`- url: ${recipe.url}`] : []),
    ...(recipe.image ? [`- image: ${recipe.image}`] : []),
    ...(recipe.installCmd ? [`- installCmd: ${recipe.installCmd}`] : []),
    ...(recipe.buildCmd ? [`- buildCmd: ${recipe.buildCmd}`] : []),
    ...(recipe.startCmd ? [`- startCmd: ${recipe.startCmd}`] : []),
    ...(recipe.port ? [`- port: ${recipe.port}`] : []),
    ...(recipe.notes?.length ? [`- notes: ${recipe.notes.join(" ")}`] : []),
  ];

  if (recipe.confidence === "high") {
    lines.push(
      "Do NOT spend extra steps re-deriving how to run this project. Only override this recipe via set_demo_recipe if it is clearly broken or incorrect.",
    );
  } else {
    lines.push(
      "Reuse this recipe as your starting point and only modify it via set_demo_recipe if needed.",
    );
  }

  return lines.join("\n");
}
