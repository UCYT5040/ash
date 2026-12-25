import type {
  AriProject,
  AriProjectMakers,
  AriProjectReadme,
  AriProjectTimeline,
  CheckEvidence,
  CheckSeverity,
  CheckStatus,
  CheckTier,
} from "@ash/shared";

import type { DecisionClient } from "../decisions/types";

export type CheckRequirement = "repo" | "timeline" | "makers" | "readme" | "decisions";

export interface GitCommandOptions {
  signal?: AbortSignal;
  throwOnError?: boolean;
}

export interface GitCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

export interface RepoHandle {
  readonly path: string;
  readonly url: string;
  readonly commitSha: string;
  git(args: readonly string[], options?: GitCommandOptions): Promise<GitCommandResult>;
  hasFile(relativePath: string): Promise<boolean>;
  readFile(relativePath: string): Promise<string>;
  listFiles(options?: { signal?: AbortSignal }): Promise<string[]>;
}

export interface CheckSubresources {
  timeline?: AriProjectTimeline;
  makers?: AriProjectMakers;
  readme?: AriProjectReadme;
}

export interface CheckContext {
  readonly project: AriProject;
  readonly program: string;
  readonly repo: RepoHandle | null;
  readonly decisions: DecisionClient | null;
  readonly decisionsReason?: string;
  readonly subresources: CheckSubresources;
  readonly signal: AbortSignal;
}

export interface CheckOutcome {
  status: CheckStatus;
  summary: string;
  evidence?: CheckEvidence[];
  severity?: CheckSeverity;
}

export interface CheckDefinition {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly tier: CheckTier;
  readonly severity: CheckSeverity;
  readonly requires?: readonly CheckRequirement[];
  readonly optionalRequires?: readonly CheckRequirement[];
  run(ctx: CheckContext): Promise<CheckOutcome> | CheckOutcome;
}

export function defineCheck(definition: CheckDefinition): CheckDefinition {
  return definition;
}
