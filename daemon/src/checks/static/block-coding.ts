import type { CheckEvidence } from "@ash/shared";
import { defineCheck } from "../types";

const BLOCK_CODING_HOSTS = new Set([
  "scratch.mit.edu",
  "www.scratch.mit.edu",
  "turbowarp.org",
  "www.turbowarp.org",
]);

const BLOCK_CODING_EXTENSIONS = new Set([
  ".sb",
  ".sb2",
  ".sb3",
  ".sprite",
  ".sprite2",
  ".sprite3",
]);

function hasBlockCodingHost(rawUrl: string | null | undefined): string | null {
  if (!rawUrl?.trim()) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    const host = parsed.hostname.toLowerCase();
    return BLOCK_CODING_HOSTS.has(host) ? host : null;
  } catch {
    return null;
  }
}

export const blockCodingCheck = defineCheck({
  id: "block-coding",
  title: "Not block coding (Scratch)",
  description:
    "Checks that the submission is not a Scratch / block-coding project (via Scratch/TurboWarp URLs or .sb/.sb2/.sb3/.sprite files).",
  tier: "static",
  severity: "blocker",
  requires: ["repo"],
  async run({ project, repo, signal }) {
    const evidence: CheckEvidence[] = [];

    const demoHost = hasBlockCodingHost(project.ship.demoUrl);
    if (demoHost && project.ship.demoUrl) {
      evidence.push({
        type: "link",
        label: "demoUrl",
        value: `${project.ship.demoUrl} (block-coding host: ${demoHost})`,
      });
    }

    const repoHost = hasBlockCodingHost(project.ship.repoUrl);
    if (repoHost) {
      evidence.push({
        type: "link",
        label: "repoUrl",
        value: `${project.ship.repoUrl} (block-coding host: ${repoHost})`,
      });
    }

    if (repo) {
      const files = await repo.listFiles({ signal });
      const matching = files.filter((file) => {
        const lower = file.toLowerCase();
        for (const ext of BLOCK_CODING_EXTENSIONS) {
          if (lower.endsWith(ext)) return true;
        }
        return false;
      });
      for (const file of matching.slice(0, 10)) {
        evidence.push({
          type: "text",
          label: "block-coding file",
          value: file,
        });
      }
      if (matching.length > 0) {
        return {
          status: "fail",
          summary: `Detected ${matching.length} Scratch/block-coding file(s) (e.g. ${matching[0]}). Block coding projects are not eligible.`,
          evidence,
        };
      }
    }

    if (evidence.length > 0) {
      return {
        status: "fail",
        summary:
          "Submission links to a Scratch/TurboWarp block-coding host. Block coding projects are not eligible.",
        evidence,
      };
    }

    return {
      status: "pass",
      summary:
        "No Scratch/TurboWarp URLs or block-coding project files detected.",
    };
  },
});
