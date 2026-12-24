import path from "node:path";
import { defineCheck } from "../types";

const SOURCE_EXTENSIONS = new Set([
  ".ts", ".tsx", ".mts", ".cts",
  ".js", ".jsx", ".mjs", ".cjs",
  ".py", ".pyw", ".ipynb",
  ".rs", ".go", ".zig", ".nim", ".v", ".sv", ".vhd", ".vhdl",
  ".c", ".h", ".cc", ".cpp", ".cxx", ".hh", ".hpp", ".hxx",
  ".cs", ".fs", ".vb",
  ".java", ".kt", ".kts", ".groovy", ".scala",
  ".swift", ".m", ".mm",
  ".rb", ".php", ".pl", ".lua", ".dart", ".elm",
  ".ex", ".exs", ".erl", ".hrl", ".hs", ".ml", ".mli", ".clj", ".cljs", ".lisp", ".scm",
  ".r", ".jl",
  ".svelte", ".vue", ".astro", ".html", ".htm", ".css", ".scss", ".sass", ".less",
  ".sh", ".bash", ".zsh", ".fish", ".ps1", ".bat", ".cmd",
  ".sql", ".graphql", ".gql", ".proto", ".wasm",
  ".gd", ".gdshader", ".glsl", ".hlsl", ".wgsl", ".metal",
  ".ino", ".pde", ".kicad_sch", ".kicad_pcb", ".scad", ".step", ".stl",
]);

const SOURCE_FILENAMES = new Set([
  "makefile",
  "cmakelists.txt",
  "dockerfile",
  "vagrantfile",
  "justfile",
  "rakefile",
  "gemfile",
]);

const IGNORED_PATH_PREFIXES = ["node_modules/", "vendor/", "dist/", "build/", ".git/"];

function isSourceFile(filePath: string): boolean {
  const lower = filePath.toLowerCase();
  if (IGNORED_PATH_PREFIXES.some((prefix) => lower.startsWith(prefix))) {
    return false;
  }
  const base = path.posix.basename(lower);
  if (SOURCE_FILENAMES.has(base)) {
    return true;
  }
  const ext = path.posix.extname(base);
  return SOURCE_EXTENSIONS.has(ext);
}

export const sourceCodeCheck = defineCheck({
  id: "source-code",
  title: "Source code present",
  description: "Checks that the repository contains actual source code files (not only docs or assets).",
  tier: "static",
  severity: "blocker",
  requires: ["repo"],
  async run({ repo }) {
    if (!repo) {
      return { status: "skip", summary: "Repository was not cloned." };
    }

    const files = await repo.listFiles();
    const sourceFiles = files.filter(isSourceFile);

    if (sourceFiles.length === 0) {
      return {
        status: "fail",
        summary: `No source code files found among ${files.length} tracked file(s).`,
        evidence: [
          { type: "metric", label: "trackedFiles", value: String(files.length) },
          { type: "metric", label: "sourceFiles", value: "0" },
        ],
      };
    }

    const extCounts = new Map<string, number>();
    for (const file of sourceFiles) {
      const ext = path.posix.extname(file).toLowerCase() || path.posix.basename(file).toLowerCase();
      extCounts.set(ext, (extCounts.get(ext) ?? 0) + 1);
    }
    const topExts = [...extCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([ext, count]) => `${ext} (${count})`)
      .join(", ");

    return {
      status: "pass",
      summary: `Found ${sourceFiles.length} source file(s) (${topExts}).`,
      evidence: [
        { type: "metric", label: "sourceFiles", value: String(sourceFiles.length) },
        { type: "metric", label: "trackedFiles", value: String(files.length) },
        { type: "text", label: "extensions", value: topExts },
      ],
    };
  },
});
