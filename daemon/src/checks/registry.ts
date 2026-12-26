import type { CheckTier } from "@ash/shared";
import { acpChecks } from "./acp/specs";
import { ariFlagsCheck } from "./static/ari-flags";
import { blockCodingCheck } from "./static/block-coding";
import { commitFrequencyCheck } from "./static/commit-frequency";
import { committedExecutablesCheck } from "./static/committed-executables";
import { demoHostCheck } from "./static/demo-host";
import { newCommitsCheck } from "./static/new-commits";
import { nonCodeFileHoursCheck } from "./static/non-code-file-hours";
import { otherContributorsCheck } from "./static/other-contributors";
import { readmeAiCheck } from "./static/readme-ai";
import { readmeAuthorCheck } from "./static/readme-author";
import { readmeExistsCheck } from "./static/readme-exists";
import { readmeLengthCheck } from "./static/readme-length";
import { readmeLinksCheck } from "./static/readme-links";
import { repoForkCheck } from "./static/repo-fork";
import { repoUrlCheck } from "./static/repo-url";
import { screenshotShowsProgramCheck } from "./static/screenshot-shows-program";
import { sourceCodeCheck } from "./static/source-code";
import type { CheckDefinition } from "./types";

export const staticChecks: readonly CheckDefinition[] = [
  repoUrlCheck,
  sourceCodeCheck,
  demoHostCheck,
  ariFlagsCheck,
  newCommitsCheck,
  commitFrequencyCheck,
  nonCodeFileHoursCheck,
  readmeExistsCheck,
  readmeLengthCheck,
  readmeAiCheck,
  readmeLinksCheck,
  readmeAuthorCheck,
  repoForkCheck,
  committedExecutablesCheck,
  otherContributorsCheck,
  blockCodingCheck,
  screenshotShowsProgramCheck,
];

export const allChecks: readonly CheckDefinition[] = [...staticChecks, ...acpChecks];

export class CheckSelectionError extends Error {
  readonly code = "USAGE_ERROR";
  readonly exitCode = 2;

  constructor(message: string) {
    super(message);
    this.name = "CheckSelectionError";
  }
}

export interface CheckFilter {
  tier?: CheckTier;
  only?: readonly string[];
  skip?: readonly string[];
}

export function selectChecks(
  filter: CheckFilter = {},
  checks: readonly CheckDefinition[] = allChecks,
): CheckDefinition[] {
  const byId = new Map<string, CheckDefinition>();
  for (const check of checks) {
    byId.set(check.id, check);
  }

  let selected: CheckDefinition[] = filter.tier
    ? checks.filter((check) => check.tier === filter.tier)
    : [...checks];

  if (filter.only && filter.only.length > 0) {
    const unknown = filter.only.filter((id) => !byId.has(id));
    if (unknown.length > 0) {
      throw new CheckSelectionError(
        `Unknown check id(s): ${unknown.join(", ")}. Run \`ash checks list\` to see available checks.`,
      );
    }
    const onlySet = new Set(filter.only);
    selected = selected.filter((check) => onlySet.has(check.id));
  }

  if (filter.skip && filter.skip.length > 0) {
    const skipSet = new Set(filter.skip);
    selected = selected.filter((check) => !skipSet.has(check.id));
  }

  return selected;
}
