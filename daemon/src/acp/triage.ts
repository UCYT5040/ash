import { randomUUID } from "node:crypto";
import { unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_REVIEW_GUIDE_MARKDOWN,
  getAriPrefilledDeflationReason,
  type AcpAvailableCommand,
  type AcpSession,
  type AriProject,
  type AuditBundle,
  type CheckResult,
  type DemoRecipe,
  type Recommendation,
  type ReviewerComment,
  type ReviewerStyleProfile,
  type TranscriptEntry,
} from "@ash/shared";
import { ACP_CHECK_SPECS } from "../checks/acp/specs";
import { formatDemoRecipeForAcp } from "../runner/detect-recipe";
import { AcpStdioClient, type AcpMcpServerConfig, type AcpMcpServerEnv } from "./client";
import {
  evaluatePermissionRequest,
  pickPermissionOptionId,
  type AcpPermissionOption,
  type AcpToolCallInfo,
} from "./permissions";
import { buildAcpLaunchArgs, detectAcpProviders } from "./providers";
import type { AcpStore, StoredAcpCheckResult } from "./store";
import type { AcpProvider } from "../config/store";

export interface BuildTriagePromptInput {
  programSlug: string;
  programName?: string;
  project: AriProject;
  audit: AuditBundle;
  demoRecipe: DemoRecipe | null;
  runnerBackend: string | null;
  handoffTranscript?: readonly TranscriptEntry[];
  feedbackPrompt?: string;
  reviewGuide?: string;
  styleProfile?: ReviewerStyleProfile | null;
  reviewerComments?: readonly ReviewerComment[];
}

export function formatReviewerCommentsForPrompt(
  comments: readonly ReviewerComment[],
): string {
  return comments
    .map((c) => {
      const who = c.authorName?.trim() || c.authorReviewerId;
      return `- [${who}, ${c.createdAt}]: ${c.body.trim()}`;
    })
    .join("\n");
}

export function formatStyleProfileForPrompt(profile: ReviewerStyleProfile): string {
  const lines: string[] = [
    profile.overallSummary.trim(),
  ];
  if (profile.mannerisms.length > 0) {
    lines.push("", "Characteristic mannerisms:");
    for (const m of profile.mannerisms.slice(0, 12)) {
      if (m.trim()) lines.push(`- ${m.trim()}`);
    }
  }
  lines.push(
    "",
    `Approval justification style (\`internalNote\` for approved): ${profile.justificationStyle.trim()}`,
    ...(profile.rejectionAuditStyle?.trim()
      ? [`Rejection / changes internal audit style (\`internalNote\` for changes/rejected): ${profile.rejectionAuditStyle.trim()}`]
      : []),
    `Technical features style (\`technicalFeatures\`): ${profile.technicalFeaturesStyle.trim()}`,
    `Maker note style (\`draftNote\` for approvals): ${profile.makerNoteStyle.trim()}`,
    `Reject / changes note style (\`draftNote\` for changes/rejected): ${profile.rejectMessageStyle.trim()}`,
  );

  const sampleRefs = profile.examples.slice(0, 8);
  if (sampleRefs.length > 0) {
    lines.push("", "Verbatim reference excerpts from this reviewer's past reviews (imitate voice/cadence, never copy facts):");
    for (const ex of sampleRefs) {
      lines.push(`- [${ex.kind} | ${ex.source} | ${ex.decision}] "${ex.text.replace(/\s+/g, " ").trim()}"`);
    }
  }
  return lines.join("\n");
}

export function formatTranscriptHandoff(entries: readonly TranscriptEntry[], maxChars = 6000): string {
  if (entries.length === 0) return "";
  const lines: string[] = [];
  for (const entry of entries) {
    const snippet = entry.content.trim().slice(0, 600);
    if (!snippet) continue;
    lines.push(`[${entry.seq} ${entry.kind}] ${snippet}`);
  }
  const joined = lines.join("\n");
  if (joined.length <= maxChars) return joined;
  return `...(earlier transcript truncated)...\n${joined.slice(-maxChars)}`;
}

export function buildTriagePrompt(input: BuildTriagePromptInput): string {
  const { project, audit, demoRecipe, runnerBackend, handoffTranscript } = input;
  const checkLines = audit.checks.map(
    (c) => `- [${c.status.toUpperCase()}/${c.severity}] ${c.checkId}: ${c.summary}`,
  );
  const acpLines = ACP_CHECK_SPECS.map(
    (s) => `- ${s.id} (${s.severity}): ${s.description}`,
  );

  const programLabel = input.programName?.trim()
    ? `"${input.programName.trim()}" (id: ${input.programSlug})`
    : input.programSlug;
  const prefilledDeflationReason = getAriPrefilledDeflationReason(project);

  const sections: string[] = [
    `You are triaging submission "${project.ship.title}" for Hack Club program ${programLabel} on Ari (Ari is Hack Club's review dashboard, NOT a separate YSWS program).`,
    `Repo: ${project.ship.repoUrl}`,
    `Demo: ${project.ship.demoUrl ?? "(none)"}`,
    `Tracked time: ${Math.round(project.hours.hackatimeSeconds / 60)}m Hackatime, ${Math.round(project.hours.lapseSeconds / 60)}m Lapses (${project.evidence.clips.length} clip(s)), ${Math.round(project.hours.devlogSeconds / 60)}m devlogs, ${Math.round(project.hours.afterLastCommitSeconds / 60)}m after last commit, ${Math.round(project.hours.aiDiscountedSeconds / 60)}m AI-discounted.`,
    `Note: \`ship.meta\` fields referencing the current program (e.g. "Phantom project", "Phantom submission", "Phantom new work", "Phantom tracked total") describe THIS submission itself and are NOT evidence of double-dipping.`,
    ...(prefilledDeflationReason
      ? [
          "",
          "Ari prefilled deflation reason (preserve and append/edit if recommending additional deflation; keep intact if approving with no extra deflation):",
          prefilledDeflationReason,
        ]
      : []),
    "",
    "Static check results (already computed):",
    ...(checkLines.length > 0 ? checkLines : ["- (none)"]),
    "",
    "DemoRecipe guidance:",
    formatDemoRecipeForAcp(demoRecipe),
    "",
    `Execution sandbox: ${runnerBackend ? `ASH MCP run_command uses "${runnerBackend}"` : "No sandboxed CommandRunner available"}. Prefer ASH MCP tools (get_submission_context, list_repo_files, read_repo_file, run_command). Any command outside a Podman/Docker/Bottle sandbox will prompt the human reviewer for permission.`,
    "",
    "Required workflow:",
    "1. Call `get_submission_context` to inspect compact Ari metadata, warnings, pastProjects, fileHours, commits, and ACP check instructions.",
    "2. Inspect repository files efficiently (use `search_repo` to locate code and `read_repo_file` with `startLine`/`endLine` instead of reading whole large files; run sandboxed checks only if helpful).",
    "3. Only call `set_demo_recipe` if the detected DemoRecipe is missing, wrong, or low-confidence. Only call `save_browser_script` if a helper script genuinely speeds up testing (e.g. skipping an artificial wait timer).",
    `4. Fulfill ALL ${ACP_CHECK_SPECS.length} ACP checks in ONE batch call to \`record_acp_checks\`:`,
    ...acpLines,
    "5. Call `submit_recommendation` ONCE with your final immutable recommendation:",
    "   - Recommend `approved` with a clear justification (or `changes`/`rejected` if blocking issues warrant it).",
    "   - `internalNote`: for `approved`, write a realistic internal review justification satisfying every requirement in the Program Review & Justification Guide (and matching the Reviewer Writing Style Profile when provided). For `changes`/`rejected`, keep `internalNote` very brief and direct (matching `rejectionAuditStyle` / the guide; only expand when documenting complex evidence).",
    "   - `technicalFeatures`: for `approved`, write 1–2 concise sentences covering stack and notable features (matching reviewer style). For `changes`/`rejected`, leave empty (`\"\"`) unless specifically needed.",
    "   - `draftNote`: write a warm, encouraging, constructive maker-facing note / changes / rejection message (always reviewed by a human before sending; include deflation reasoning if hours were deflated).",
    "   - `flagDispositions`: cover any failed/warning static checks or Ari flags (explain clearly; never casually dismiss Ari flags).",
    "   - `deflateSeconds`: ONLY suggest additional deflation (beyond any automatic Fraud Squad / AI cuts) when recommending `approved` and hours appear inflated. Do NOT deflate on `changes` or `rejected` — leave omitted/null.",
    "   - `deflationReason`: optional (leave empty/omitted) if `0h` were deflated AND Ari has no prefilled Fraud Squad / automatic AI cut note. On `changes`/`rejected`, keep Ari's default/prefilled deflation reason unchanged (do not write a custom deflation reason). On `approved`, preserve Ari's prefilled text and append to or lightly edit it when adding deflation.",
    "6. If you encounter a repeatable issue that should have been handled by a static check (or a human asks you to adjust something a static check could reasonably catch — skip hyper-niche edge cases), call `report_static_check_gap` briefly and immediately continue your review.",
    "7. The Program Review & Justification Guide and Reviewer Writing Style Profile are provided ONCE below; call `get_review_guidelines` later in the session if you ever need to re-read them.",
    "",
    input.reviewGuide?.trim() || DEFAULT_REVIEW_GUIDE_MARKDOWN,
  ];

  if (input.styleProfile) {
    sections.push(
      "",
      "## Reviewer Writing Style Profile",
      "Write `internalNote`, `technicalFeatures`, `draftNote`, and `deflationReason` in this reviewer's natural voice while still meeting every requirement of the Program Review & Justification Guide above:",
      "",
      formatStyleProfileForPrompt(input.styleProfile),
    );
  }

  if (input.reviewerComments && input.reviewerComments.length > 0) {
    sections.push(
      "",
      "## Internal ASH Reviewer Comments (never submitted to Ari)",
      "These notes were written by ASH reviewers for each other. Consider them for context, but NEVER quote private reviewer chatter in `draftNote` or submit them to Ari:",
      formatReviewerCommentsForPrompt(input.reviewerComments),
    );
  }

  if (handoffTranscript && handoffTranscript.length > 0) {
    sections.push(
      "",
      "Prior session transcript excerpt (resumed/handed off from an earlier triage run):",
      formatTranscriptHandoff(handoffTranscript),
    );
  }

  if (input.feedbackPrompt?.trim()) {
    sections.push(
      "",
      "Human Reviewer Feedback & Requested Changes:",
      input.feedbackPrompt.trim(),
      "",
      "Please carefully address every feedback item above, update any affected ACP checks via `record_acp_check` or DemoRecipe via `set_demo_recipe`, and call `submit_recommendation` with a revised recommendation.",
    );
  }

  return sections.join("\n");
}

export interface BuildDeterministicRejectionReviewPromptInput {
  programSlug: string;
  programName?: string;
  project: AriProject;
  audit: AuditBundle;
  failedBlockingChecks: readonly CheckResult[];
  deterministicRejection: Recommendation;
  runnerBackend: string | null;
  handoffTranscript?: readonly TranscriptEntry[];
  reviewerComments?: readonly ReviewerComment[];
}

export function buildDeterministicRejectionReviewPrompt(
  input: BuildDeterministicRejectionReviewPromptInput,
): string {
  const { project, failedBlockingChecks, deterministicRejection, runnerBackend, handoffTranscript } =
    input;

  const checkSections: string[] = [];
  for (const check of failedBlockingChecks) {
    checkSections.push(`- ${check.title} (${check.checkId}): ${check.summary}`);
    for (const ev of (check.evidence ?? []).slice(0, 3)) {
      checkSections.push(`  - ${ev.label}: ${ev.value.slice(0, 200)}`);
    }
  }

  const programLabel = input.programName?.trim()
    ? `"${input.programName.trim()}" (id: ${input.programSlug})`
    : input.programSlug;
  const sections: string[] = [
    `You are doing a quick sanity check on a deterministic rejection for submission "${project.ship.title}" for Hack Club program ${programLabel} on Ari (Ari is Hack Club's review dashboard, NOT a separate YSWS program).`,
    `Repo: ${project.ship.repoUrl}`,
    `Demo: ${project.ship.demoUrl ?? "(none)"}`,
    "",
    "Failed blocking static check(s):",
    ...checkSections,
    "",
    "Prepared deterministic rejection note:",
    deterministicRejection.draftNote,
    "",
    `Execution sandbox: ${runnerBackend ? `ASH MCP run_command uses "${runnerBackend}"` : "No sandboxed CommandRunner available"}. You may call \`get_submission_context\`, \`list_repo_files\`, or \`read_repo_file\` only if needed to verify whether a blocking check might be wrong.`,
    "",
    "Instructions:",
    "- Unless there is a clear circumstance that proves a blocking check wrong (a false positive), do not do anything: do NOT call `record_acp_check`, `submit_recommendation`, `set_demo_recipe`, or `save_browser_script`. Just briefly confirm that the deterministic rejection stands.",
    `- Only if concrete evidence proves the failed blocking check(s) wrong: explain why, record all ${ACP_CHECK_SPECS.length} ACP checks via \`record_acp_check\`, and call \`submit_recommendation\` (dismissing the false-positive check(s) in \`flagDispositions\`) to supersede the deterministic rejection.`,
    "- If a blocking check appears broken in a repeatable way (not a hyper-niche edge case), quickly call `report_static_check_gap` and continue.",
  ];

  if (handoffTranscript && handoffTranscript.length > 0) {
    sections.push(
      "",
      "Prior session transcript excerpt:",
      formatTranscriptHandoff(handoffTranscript),
    );
  }

  if (input.reviewerComments && input.reviewerComments.length > 0) {
    sections.push(
      "",
      "Internal ASH Reviewer Comments (for context only; never submitted to Ari):",
      formatReviewerCommentsForPrompt(input.reviewerComments),
    );
  }

  return sections.join("\n");
}

export function buildMissingChecksFollowUpPrompt(
  missingCheckIds: readonly string[],
  needsRecommendation: boolean,
): string {
  const parts: string[] = [];
  if (missingCheckIds.length > 0) {
    parts.push(
      `You have not yet recorded all required ACP checks. Please call \`record_acp_checks\` once with all missing check IDs:\n${missingCheckIds.map((id) => `- ${id}`).join("\n")}`,
    );
  }
  if (needsRecommendation) {
    parts.push(
      "Then call `submit_recommendation` ONCE with your final decision, draftNote, demoExpectation, and flagDispositions.",
    );
  } else {
    parts.push(
      "Your recommendation is already recorded (and immutable), so do NOT call `submit_recommendation` again.",
    );
  }
  return parts.join("\n\n");
}

export interface RunTriageOptions {
  provider: AcpProvider;
  model: string;
  programSlug: string;
  programName?: string;
  project: AriProject;
  audit: AuditBundle;
  commitSha: string;
  repoPath: string | null;
  ownerReviewerId: string;
  ownerDaemonId: string;
  sandboxBackend: string | null;
  bottleName?: string;
  configPathOverride?: string;
  forceFresh?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  remoteHandoffTranscript?: TranscriptEntry[];
  feedbackPrompt?: string;
  reviewGuide?: string;
  styleProfile?: ReviewerStyleProfile | null;
  reviewerComments?: readonly ReviewerComment[];
  deterministicRejection?: {
    recommendation: Recommendation;
    failedBlockingChecks: readonly CheckResult[];
  };
  acpStore: AcpStore;
  mcpScriptPath: string;
  onAssistantChunk?: (text: string) => void;
  onToolUpdate?: (summary: string) => void;
  onAvailableCommands?: (commands: AcpAvailableCommand[]) => void;
  onStatus?: (message: string) => void;
  confirmUnsandboxed?: (reason: string, command?: string) => Promise<boolean>;
}

export interface TriageResult {
  session: AcpSession;
  audit: AuditBundle;
  recommendation: Recommendation | null;
  acpChecks: StoredAcpCheckResult[];
  missingAcpChecks: string[];
  resumed: boolean;
  handedOff: boolean;
  followUpSent: boolean;
  deterministicKept?: boolean;
  assistantText: string;
}

function buildMcpEnv(configPathOverride?: string): AcpMcpServerEnv[] {
  const keys = [
    "PATH",
    "HOME",
    "XDG_CONFIG_HOME",
    "XDG_DATA_HOME",
    "XDG_CACHE_HOME",
    "ASH_ARI_COOKIE",
    "ARI_BASE_URL",
    "ARI_COOKIE",
    "ASH_COORDINATOR_URL",
    "ASH_COORDINATOR_TOKEN",
  ];
  const env: AcpMcpServerEnv[] = [];
  for (const key of keys) {
    const val = process.env[key];
    if (val) env.push({ name: key, value: val });
  }
  if (configPathOverride) {
    env.push({ name: "ASH_CONFIG_PATH", value: configPathOverride });
  }
  return env;
}

function buildMcpArgs(
  options: {
    mcpScriptPath: string;
    configPathOverride?: string;
    programSlug: string;
    programName?: string;
    project: AriProject;
    commitSha: string;
    repoPath: string | null;
    sandboxBackend: string | null;
    bottleName?: string;
  },
  sessionId: string,
  extraFiles: { projectFile?: string; guidelinesFile?: string } = {},
): string[] {
  const args: string[] = [options.mcpScriptPath];
  if (options.configPathOverride) {
    args.push("--config", options.configPathOverride);
  }
  args.push(
    "mcp",
    "--program",
    options.programSlug,
    "--project",
    options.project.ship.id,
    "--session",
    sessionId,
    "--commit",
    options.commitSha,
  );
  if (options.programName?.trim()) {
    args.push("--program-name", options.programName.trim());
  }
  if (options.repoPath) {
    args.push("--repo", options.repoPath);
  }
  if (options.sandboxBackend) {
    args.push("--sandbox", options.sandboxBackend);
  }
  if (options.bottleName) {
    args.push("--bottle", options.bottleName);
  }
  if (extraFiles.projectFile) {
    args.push("--project-file", extraFiles.projectFile);
  }
  if (extraFiles.guidelinesFile) {
    args.push("--guidelines-file", extraFiles.guidelinesFile);
  }
  return args;
}

async function writeMcpTempFiles(
  sessionId: string,
  project: AriProject,
  guidelines?: { reviewGuide?: string; styleProfile?: ReviewerStyleProfile | null },
): Promise<{ projectFile: string; guidelinesFile?: string; cleanup: () => Promise<void> }> {
  const suffix = `${sessionId}-${randomUUID().slice(0, 8)}`;
  const projectFile = path.join(os.tmpdir(), `ash-mcp-project-${suffix}.json`);
  await writeFile(projectFile, JSON.stringify(project), { encoding: "utf8", mode: 0o600 });

  let guidelinesFile: string | undefined;
  if (guidelines && (guidelines.reviewGuide || guidelines.styleProfile)) {
    guidelinesFile = path.join(os.tmpdir(), `ash-mcp-guidelines-${suffix}.json`);
    await writeFile(guidelinesFile, JSON.stringify(guidelines), {
      encoding: "utf8",
      mode: 0o600,
    });
  }

  return {
    projectFile,
    ...(guidelinesFile ? { guidelinesFile } : {}),
    async cleanup() {
      await unlink(projectFile).catch(() => {});
      if (guidelinesFile) await unlink(guidelinesFile).catch(() => {});
    },
  };
}

export async function runTriage(options: RunTriageOptions): Promise<TriageResult> {
  const detected = detectAcpProviders().find((p) => p.id === options.provider);
  if (!detected) {
    throw new Error(
      `ACP provider "${options.provider}" is not installed on PATH. Run \`ash acp providers\` to inspect available providers.`,
    );
  }

  const now = new Date().toISOString();
  const priorSession = options.acpStore.getLatestSession(
    options.programSlug,
    options.project.ship.id,
  );
  const canTryResume =
    !options.forceFresh &&
    Boolean(priorSession?.acpSessionId) &&
    priorSession?.ownerReviewerId === options.ownerReviewerId;
  const shouldHandoff = Boolean(
    (priorSession && (!canTryResume || priorSession.ownerReviewerId !== options.ownerReviewerId)) ||
      (options.remoteHandoffTranscript && options.remoteHandoffTranscript.length > 0),
  );

  let sessionId = canTryResume ? priorSession!.sessionId : randomUUID();
  let handedOffFromSessionId: string | null = shouldHandoff ? priorSession!.sessionId : null;
  let handoffTranscript: TranscriptEntry[] = [];

  if (priorSession) {
    handoffTranscript = options.acpStore.getTranscript(priorSession.sessionId);
  }
  if (handoffTranscript.length === 0 && options.remoteHandoffTranscript?.length) {
    handoffTranscript = options.remoteHandoffTranscript;
  }

  const session: AcpSession = {
    sessionId,
    acpSessionId: canTryResume ? priorSession!.acpSessionId : null,
    programSlug: options.programSlug,
    projectId: options.project.ship.id,
    ownerReviewerId: options.ownerReviewerId,
    ownerDaemonId: options.ownerDaemonId,
    handedOffFromSessionId,
    status: "running",
    lastCommitSha: options.commitSha,
    createdAt: canTryResume ? priorSession!.createdAt : now,
    updatedAt: now,
  };
  options.acpStore.upsertSession(session);

  let assistantBuffer = "";
  const handlePermission = async (
    toolCall: AcpToolCallInfo,
    permOptions: readonly AcpPermissionOption[],
  ) => {
    const evalResult = evaluatePermissionRequest(toolCall, {
      mcpRunnerBackend: options.sandboxBackend,
    });
    let allow = evalResult.decision === "allow";
    if (evalResult.decision === "prompt") {
      allow = options.confirmUnsandboxed
        ? await options.confirmUnsandboxed(evalResult.reason, evalResult.command)
        : false;
    }
    const optionId = pickPermissionOptionId(permOptions, allow);
    options.acpStore.appendTranscript(
      sessionId,
      "system",
      `permission ${allow ? "ALLOW" : "DENY"}: ${toolCall.title ?? toolCall.kind ?? "tool"} (${evalResult.reason})`,
    );
    return optionId ? { optionId } : { optionId: null, cancelled: true };
  };

  const launchArgs = buildAcpLaunchArgs(options.provider, detected.binaryPath, options.model);
  const client = new AcpStdioClient(launchArgs, {
    cwd: options.repoPath ?? process.cwd(),
    callbacks: {
      onAssistantChunk(text) {
        assistantBuffer += text;
        options.onAssistantChunk?.(text);
      },
      onToolUpdate(summary) {
        options.onToolUpdate?.(summary);
      },
      onAvailableCommands(commands) {
        options.acpStore.saveProviderCommands(options.provider, commands);
        options.acpStore.saveAvailableCommands(
          options.programSlug,
          options.project.ship.id,
          commands,
        );
        options.onAvailableCommands?.(commands);
      },
      onPermissionRequest: handlePermission,
    },
  });

  let resumed = false;
  let handedOff = shouldHandoff;
  let followUpSent = false;
  let tempFiles: Awaited<ReturnType<typeof writeMcpTempFiles>> | null = null;
  const onAbort = () => {
    void client.close();
  };
  if (options.signal?.aborted) {
    throw options.signal.reason instanceof Error
      ? options.signal.reason
      : new Error("Cancelled by reviewer.");
  }
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    options.onStatus?.(`Starting ${detected.label} ACP (${options.model})...`);
    tempFiles = await writeMcpTempFiles(sessionId, options.project, {
      reviewGuide: options.reviewGuide,
      styleProfile: options.styleProfile ?? null,
    });
    const init = await client.initialize();
    const mcpServers: AcpMcpServerConfig[] = [
      {
        name: "ash",
        command: process.execPath,
        args: buildMcpArgs(options, sessionId, {
          projectFile: tempFiles.projectFile,
          guidelinesFile: tempFiles.guidelinesFile,
        }),
        env: buildMcpEnv(options.configPathOverride),
      },
    ];
    const cwd = options.repoPath ?? process.cwd();

    let acpSessionResult = null;
    if (canTryResume && priorSession?.acpSessionId) {
      const supportsLoad = Boolean(init.agentCapabilities?.loadSession);
      const supportsResume = Boolean(init.agentCapabilities?.sessionCapabilities?.resume);
      if (supportsLoad || supportsResume) {
        try {
          acpSessionResult = supportsLoad
            ? await client.loadSession(priorSession.acpSessionId, cwd, mcpServers)
            : await client.resumeSession(priorSession.acpSessionId, cwd, mcpServers);
          resumed = true;
          options.onStatus?.(`Resumed ACP session ${acpSessionResult.sessionId}.`);
          options.acpStore.appendTranscript(
            sessionId,
            "system",
            `Resumed ACP session ${acpSessionResult.sessionId} for commit ${options.commitSha}.`,
          );
        } catch (err) {
          options.onStatus?.(
            `Could not resume prior ACP session (${err instanceof Error ? err.message : String(err)}); starting fresh with transcript handoff.`,
          );
          handedOff = true;
          handedOffFromSessionId = priorSession.sessionId;
          sessionId = randomUUID();
          options.acpStore.upsertSession({
            ...session,
            sessionId,
            acpSessionId: null,
            handedOffFromSessionId,
            createdAt: now,
            updatedAt: new Date().toISOString(),
          });
          // Re-build MCP server args with the new sessionId.
          mcpServers[0]!.args = buildMcpArgs(options, sessionId, {
            projectFile: tempFiles.projectFile,
            guidelinesFile: tempFiles.guidelinesFile,
          });
        }
      }
    }

    if (!acpSessionResult) {
      acpSessionResult = await client.newSession(cwd, mcpServers);
      options.onStatus?.(`Created ACP session ${acpSessionResult.sessionId}.`);
    }

    const activeAcpSessionId = acpSessionResult.sessionId || priorSession?.acpSessionId || sessionId;
    options.acpStore.updateSessionStatus(sessionId, "running", {
      acpSessionId: activeAcpSessionId,
      lastCommitSha: options.commitSha,
    });

    await client.setModel(activeAcpSessionId, options.model, acpSessionResult.configOptions);

    const activeRecipe =
      options.acpStore.getDemoRecipe(options.programSlug, options.project.ship.id) ??
      options.audit.demoRecipe;

    const isDeterministicReview =
      Boolean(options.deterministicRejection) && !(resumed && options.feedbackPrompt?.trim());

    const promptText =
      resumed && options.feedbackPrompt?.trim()
        ? [
            `Human reviewer feedback for re-triage of "${options.project.ship.title}" (${options.programSlug}/${options.project.ship.id}):`,
            "",
            options.feedbackPrompt.trim(),
            "",
            "Please address every item above, update any affected ACP checks (`record_acp_check`) or DemoRecipe (`set_demo_recipe`) if needed, and call `submit_recommendation` with a revised recommendation reflecting this feedback. If the reviewer asked for a fix that a static check should reasonably have caught (excluding hyper-niche edge cases), quickly call `report_static_check_gap` and continue.",
          ].join("\n")
        : isDeterministicReview && options.deterministicRejection
          ? buildDeterministicRejectionReviewPrompt({
              programSlug: options.programSlug,
              programName: options.programName,
              project: options.project,
              audit: options.audit,
              failedBlockingChecks: options.deterministicRejection.failedBlockingChecks,
              deterministicRejection: options.deterministicRejection.recommendation,
              runnerBackend: options.sandboxBackend,
              handoffTranscript: resumed ? undefined : handoffTranscript,
              reviewerComments: options.reviewerComments,
            })
          : buildTriagePrompt({
              programSlug: options.programSlug,
              programName: options.programName,
              project: options.project,
              audit: options.audit,
              demoRecipe: activeRecipe,
              runnerBackend: options.sandboxBackend,
              handoffTranscript: resumed ? undefined : handoffTranscript,
              feedbackPrompt: options.feedbackPrompt,
              reviewGuide: options.reviewGuide,
              styleProfile: options.styleProfile,
              reviewerComments: options.reviewerComments,
            });

    options.acpStore.appendTranscript(sessionId, "user", promptText);
    await client.prompt(activeAcpSessionId, promptText, options.timeoutMs ?? 300_000);
    if (assistantBuffer.trim()) {
      options.acpStore.appendTranscript(sessionId, "assistant", assistantBuffer.trim());
    }

    // Check for missing ACP checks or missing recommendation and send ONE follow-up if needed.
    const findMissing = () => {
      const checks = options.acpStore.getAcpCheckResults(sessionId);
      const recordedIds = new Set(checks.map((c) => c.checkId));
      const missing = ACP_CHECK_SPECS.map((s) => s.id).filter((id) => !recordedIds.has(id));
      const rec = options.acpStore.getLatestRecommendation(
        options.programSlug,
        options.project.ship.id,
      );
      const recForSession = rec && rec.sessionId === sessionId ? rec : null;
      return { checks, missing, recForSession };
    };

    let state = findMissing();

    // If reviewing a deterministic rejection and ACP did nothing, keep the deterministic rejection.
    if (isDeterministicReview && options.deterministicRejection && !state.recForSession && state.checks.length === 0) {
      const savedRec: Recommendation = {
        ...options.deterministicRejection.recommendation,
        sessionId,
      };
      options.acpStore.saveRecommendation(savedRec);
      options.acpStore.updateSessionStatus(sessionId, "completed", {
        acpSessionId: activeAcpSessionId,
        lastCommitSha: options.commitSha,
      });
      return {
        session: options.acpStore.getSession(sessionId)!,
        audit: options.audit,
        recommendation: savedRec,
        acpChecks: [],
        missingAcpChecks: [],
        resumed,
        handedOff,
        followUpSent: false,
        deterministicKept: true,
        assistantText: assistantBuffer.trim(),
      };
    }

    if (state.missing.length > 0 || !state.recForSession) {
      followUpSent = true;
      const followUp = buildMissingChecksFollowUpPrompt(
        state.missing,
        !state.recForSession,
      );
      options.onStatus?.(
        `Sending follow-up turn for ${state.missing.length} missing ACP check(s)${state.recForSession ? "" : " and recommendation"}...`,
      );
      const prevLen = assistantBuffer.length;
      options.acpStore.appendTranscript(sessionId, "user", followUp);
      await client.prompt(activeAcpSessionId, followUp, options.timeoutMs ?? 300_000);
      const followUpReply = assistantBuffer.slice(prevLen).trim();
      if (followUpReply) {
        options.acpStore.appendTranscript(sessionId, "assistant", followUpReply);
      }
      state = findMissing();
    }

    let finalRec = state.recForSession;
    let deterministicKept = false;
    if (isDeterministicReview && options.deterministicRejection && !finalRec) {
      finalRec = {
        ...options.deterministicRejection.recommendation,
        sessionId,
      };
      options.acpStore.saveRecommendation(finalRec);
      deterministicKept = true;
    }

    options.acpStore.updateSessionStatus(sessionId, "completed", {
      acpSessionId: activeAcpSessionId,
      lastCommitSha: options.commitSha,
    });

    const finalSession = options.acpStore.getSession(sessionId)!;
    return {
      session: finalSession,
      audit: options.audit,
      recommendation: finalRec,
      acpChecks: state.checks,
      missingAcpChecks: state.missing,
      resumed,
      handedOff,
      followUpSent,
      ...(isDeterministicReview ? { deterministicKept } : {}),
      assistantText: assistantBuffer.trim(),
    };
  } catch (err) {
    options.acpStore.updateSessionStatus(sessionId, "error", {
      lastCommitSha: options.commitSha,
    });
    throw err;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    await client.close();
    await tempFiles?.cleanup();
  }
}

export interface RunAcpChatOptions {
  provider: AcpProvider;
  model: string;
  programSlug: string;
  project: AriProject;
  commitSha: string;
  repoPath: string | null;
  message: string;
  ownerReviewerId: string;
  ownerDaemonId: string;
  sandboxBackend: string | null;
  bottleName?: string;
  configPathOverride?: string;
  forceFresh?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  remoteHandoffTranscript?: TranscriptEntry[];
  acpStore: AcpStore;
  mcpScriptPath: string;
  onAssistantChunk?: (text: string) => void;
  onToolUpdate?: (summary: string) => void;
  onAvailableCommands?: (commands: AcpAvailableCommand[]) => void;
  onStatus?: (message: string) => void;
  confirmUnsandboxed?: (reason: string, command?: string) => Promise<boolean>;
}

export interface AcpChatResult {
  session: AcpSession;
  assistantText: string;
  recommendation: Recommendation | null;
  acpChecks: StoredAcpCheckResult[];
  resumed: boolean;
  handedOff: boolean;
}

export async function runAcpChatTurn(options: RunAcpChatOptions): Promise<AcpChatResult> {
  const detected = detectAcpProviders().find((p) => p.id === options.provider);
  if (!detected) {
    throw new Error(
      `ACP provider "${options.provider}" is not installed on PATH. Run \`ash acp providers\` to inspect available providers.`,
    );
  }

  const now = new Date().toISOString();
  const priorSession = options.acpStore.getLatestSession(
    options.programSlug,
    options.project.ship.id,
  );
  const canTryResume =
    !options.forceFresh &&
    Boolean(priorSession?.acpSessionId) &&
    priorSession?.ownerReviewerId === options.ownerReviewerId;
  const shouldHandoff = Boolean(
    (priorSession && (!canTryResume || priorSession.ownerReviewerId !== options.ownerReviewerId)) ||
      (options.remoteHandoffTranscript && options.remoteHandoffTranscript.length > 0),
  );

  let sessionId = canTryResume ? priorSession!.sessionId : randomUUID();
  let handedOffFromSessionId: string | null = shouldHandoff ? priorSession!.sessionId : null;
  let handoffTranscript: TranscriptEntry[] = [];

  if (priorSession) {
    handoffTranscript = options.acpStore.getTranscript(priorSession.sessionId);
  }
  if (handoffTranscript.length === 0 && options.remoteHandoffTranscript?.length) {
    handoffTranscript = options.remoteHandoffTranscript;
  }

  const session: AcpSession = {
    sessionId,
    acpSessionId: canTryResume ? priorSession!.acpSessionId : null,
    programSlug: options.programSlug,
    projectId: options.project.ship.id,
    ownerReviewerId: options.ownerReviewerId,
    ownerDaemonId: options.ownerDaemonId,
    handedOffFromSessionId,
    status: "running",
    lastCommitSha: options.commitSha,
    createdAt: canTryResume ? priorSession!.createdAt : now,
    updatedAt: now,
  };
  options.acpStore.upsertSession(session);

  let assistantBuffer = "";
  const handlePermission = async (
    toolCall: AcpToolCallInfo,
    permOptions: readonly AcpPermissionOption[],
  ) => {
    const evalResult = evaluatePermissionRequest(toolCall, {
      mcpRunnerBackend: options.sandboxBackend,
    });
    let allow = evalResult.decision === "allow";
    if (evalResult.decision === "prompt") {
      allow = options.confirmUnsandboxed
        ? await options.confirmUnsandboxed(evalResult.reason, evalResult.command)
        : false;
    }
    const optionId = pickPermissionOptionId(permOptions, allow);
    options.acpStore.appendTranscript(
      sessionId,
      "system",
      `permission ${allow ? "ALLOW" : "DENY"}: ${toolCall.title ?? toolCall.kind ?? "tool"} (${evalResult.reason})`,
    );
    return optionId ? { optionId } : { optionId: null, cancelled: true };
  };

  const launchArgs = buildAcpLaunchArgs(options.provider, detected.binaryPath, options.model);
  const client = new AcpStdioClient(launchArgs, {
    cwd: options.repoPath ?? process.cwd(),
    callbacks: {
      onAssistantChunk(text) {
        assistantBuffer += text;
        options.onAssistantChunk?.(text);
      },
      onToolUpdate(summary) {
        options.onToolUpdate?.(summary);
      },
      onAvailableCommands(commands) {
        options.acpStore.saveProviderCommands(options.provider, commands);
        options.acpStore.saveAvailableCommands(
          options.programSlug,
          options.project.ship.id,
          commands,
        );
        options.onAvailableCommands?.(commands);
      },
      onPermissionRequest: handlePermission,
    },
  });

  let resumed = false;
  let handedOff = shouldHandoff;
  let chatTempFiles: Awaited<ReturnType<typeof writeMcpTempFiles>> | null = null;
  const onAbort = () => {
    void client.close();
  };
  if (options.signal?.aborted) {
    throw options.signal.reason instanceof Error
      ? options.signal.reason
      : new Error("Cancelled by reviewer.");
  }
  options.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    options.onStatus?.(`Connecting to ${detected.label} ACP (${options.model})...`);
    chatTempFiles = await writeMcpTempFiles(sessionId, options.project);
    const init = await client.initialize();
    const mcpServers: AcpMcpServerConfig[] = [
      {
        name: "ash",
        command: process.execPath,
        args: buildMcpArgs(options, sessionId, {
          projectFile: chatTempFiles.projectFile,
        }),
        env: buildMcpEnv(options.configPathOverride),
      },
    ];
    const cwd = options.repoPath ?? process.cwd();

    let acpSessionResult = null;
    if (canTryResume && priorSession?.acpSessionId) {
      const supportsLoad = Boolean(init.agentCapabilities?.loadSession);
      const supportsResume = Boolean(init.agentCapabilities?.sessionCapabilities?.resume);
      if (supportsLoad || supportsResume) {
        try {
          acpSessionResult = supportsLoad
            ? await client.loadSession(priorSession.acpSessionId, cwd, mcpServers)
            : await client.resumeSession(priorSession.acpSessionId, cwd, mcpServers);
          resumed = true;
          options.onStatus?.(`Resumed session ${acpSessionResult.sessionId}.`);
        } catch (err) {
          options.onStatus?.(
            `Could not resume prior session (${err instanceof Error ? err.message : String(err)}); starting fresh with handoff.`,
          );
          handedOff = true;
          handedOffFromSessionId = priorSession.sessionId;
          sessionId = randomUUID();
          options.acpStore.upsertSession({
            ...session,
            sessionId,
            acpSessionId: null,
            handedOffFromSessionId,
            createdAt: now,
            updatedAt: new Date().toISOString(),
          });
          mcpServers[0]!.args = buildMcpArgs(options, sessionId, {
            projectFile: chatTempFiles.projectFile,
          });
        }
      }
    }

    if (!acpSessionResult) {
      acpSessionResult = await client.newSession(cwd, mcpServers);
      options.onStatus?.(`Started session ${acpSessionResult.sessionId}.`);
    }

    const activeAcpSessionId = acpSessionResult.sessionId || priorSession?.acpSessionId || sessionId;
    options.acpStore.updateSessionStatus(sessionId, "running", {
      acpSessionId: activeAcpSessionId,
      lastCommitSha: options.commitSha,
    });

    await client.setModel(activeAcpSessionId, options.model, acpSessionResult.configOptions);

    const promptText =
      !resumed && handoffTranscript.length > 0
        ? [
            `Continuing review discussion for Ari submission "${options.project.ship.title}" (${options.programSlug}/${options.project.ship.id}).`,
            "Prior session transcript excerpt:",
            formatTranscriptHandoff(handoffTranscript),
            "",
            "Reviewer message:",
            options.message.trim(),
          ].join("\n")
        : options.message.trim();

    options.acpStore.appendTranscript(sessionId, "user", options.message.trim());
    options.onStatus?.("Waiting for agent response...");
    await client.prompt(activeAcpSessionId, promptText, options.timeoutMs ?? 300_000);
    if (assistantBuffer.trim()) {
      options.acpStore.appendTranscript(sessionId, "assistant", assistantBuffer.trim());
    }

    options.acpStore.updateSessionStatus(sessionId, "completed", {
      acpSessionId: activeAcpSessionId,
      lastCommitSha: options.commitSha,
    });

    const finalSession = options.acpStore.getSession(sessionId)!;
    const recommendation = options.acpStore.getLatestRecommendation(
      options.programSlug,
      options.project.ship.id,
    );
    const acpChecks = options.acpStore.getAcpCheckResults(sessionId);

    return {
      session: finalSession,
      assistantText: assistantBuffer.trim(),
      recommendation,
      acpChecks,
      resumed,
      handedOff,
    };
  } catch (err) {
    options.acpStore.updateSessionStatus(sessionId, "error", {
      lastCommitSha: options.commitSha,
    });
    throw err;
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    await client.close();
    await chatTempFiles?.cleanup();
  }
}

export interface ProbeAcpCommandsOptions {
  provider: AcpProvider;
  model: string;
  programSlug: string;
  projectId: string;
  cwd?: string;
  acpStore: AcpStore;
  waitMs?: number;
}

export async function probeAcpAvailableCommands(
  options: ProbeAcpCommandsOptions,
): Promise<AcpAvailableCommand[]> {
  const detected = detectAcpProviders().find((p) => p.id === options.provider);
  if (!detected) {
    throw new Error(
      `ACP provider "${options.provider}" is not installed on PATH. Run \`ash acp providers\` to inspect available providers.`,
    );
  }

  let received: AcpAvailableCommand[] | null = null;
  let resolveCommands: (() => void) | null = null;
  const commandsPromise = new Promise<void>((resolve) => {
    resolveCommands = resolve;
  });

  const launchArgs = buildAcpLaunchArgs(options.provider, detected.binaryPath, options.model);
  const client = new AcpStdioClient(launchArgs, {
    cwd: options.cwd ?? process.cwd(),
    callbacks: {
      onAvailableCommands(commands) {
        received = commands;
        resolveCommands?.();
        resolveCommands = null;
      },
    },
  });

  try {
    await client.initialize();
    const sessionRes = await client.newSession(options.cwd ?? process.cwd(), []);
    if (sessionRes.sessionId && options.model) {
      await client
        .setModel(sessionRes.sessionId, options.model, sessionRes.configOptions)
        .catch(() => false);
    }

    if (received === null) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        commandsPromise,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, options.waitMs ?? 1500);
        }),
      ]);
      if (timer) clearTimeout(timer);
    }

    if (received !== null) {
      options.acpStore.saveProviderCommands(options.provider, received);
      options.acpStore.saveAvailableCommands(options.programSlug, options.projectId, received);
      return received;
    }
    const providerCached = options.acpStore.getProviderCommands(options.provider);
    if (providerCached.length > 0) return providerCached;
    return options.acpStore.getAvailableCommands(options.programSlug, options.projectId);
  } finally {
    await client.close();
  }
}
