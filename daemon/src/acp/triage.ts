import { randomUUID } from "node:crypto";
import type {
  AcpSession,
  AriProject,
  AuditBundle,
  DemoRecipe,
  Recommendation,
  TranscriptEntry,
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
  project: AriProject;
  audit: AuditBundle;
  demoRecipe: DemoRecipe | null;
  runnerBackend: string | null;
  handoffTranscript?: readonly TranscriptEntry[];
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

  const sections: string[] = [
    `You are triaging Hack Club Ari submission "${project.ship.title}" (id: ${project.ship.id}, program: ${input.programSlug}).`,
    `Repo: ${project.ship.repoUrl}`,
    `Demo: ${project.ship.demoUrl ?? "(none)"}`,
    `Tracked time: ${Math.round(project.hours.hackatimeSeconds / 60)}m Hackatime, ${Math.round(project.hours.afterLastCommitSeconds / 60)}m after last commit, ${Math.round(project.hours.aiDiscountedSeconds / 60)}m AI-discounted.`,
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
    "1. Call `get_submission_context` to inspect full Ari metadata, warnings, pastProjects, fileHours, commits, and ACP check instructions.",
    "2. Inspect the repository files (and run sandboxed checks only if helpful).",
    "3. Only call `set_demo_recipe` if the detected DemoRecipe is missing, wrong, or low-confidence. Only call `save_browser_script` if a helper script genuinely speeds up testing (e.g. skipping an artificial wait timer).",
    "4. Fulfill ALL 9 ACP checks by calling `record_acp_check` for each one:",
    ...acpLines,
    "5. Call `submit_recommendation` ONCE with your final immutable recommendation:",
    "   - Recommend `approved` with a clear justification (or `changes`/`rejected` if blocking issues warrant it).",
    "   - Provide a constructive `draftNote` for the maker (always reviewed by a human before sending).",
    "   - Include `flagDispositions` for any failed/warning static checks or Ari flags (explain clearly; never casually dismiss Ari flags).",
    "   - Suggest `deflateSeconds` and `deflationReason` if hours appear inflated (weighing art/assets and overall quality).",
  ];

  if (handoffTranscript && handoffTranscript.length > 0) {
    sections.push(
      "",
      "Prior session transcript excerpt (resumed/handed off from an earlier triage run):",
      formatTranscriptHandoff(handoffTranscript),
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
      `You have not yet recorded all required ACP checks. Please call \`record_acp_check\` for each missing check ID:\n${missingCheckIds.map((id) => `- ${id}`).join("\n")}`,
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
  remoteHandoffTranscript?: TranscriptEntry[];
  acpStore: AcpStore;
  mcpScriptPath: string;
  onAssistantChunk?: (text: string) => void;
  onToolUpdate?: (summary: string) => void;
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

function buildMcpArgs(options: RunTriageOptions, sessionId: string): string[] {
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
  if (options.repoPath) {
    args.push("--repo", options.repoPath);
  }
  if (options.sandboxBackend) {
    args.push("--sandbox", options.sandboxBackend);
  }
  if (options.bottleName) {
    args.push("--bottle", options.bottleName);
  }
  return args;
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
      onPermissionRequest: handlePermission,
    },
  });

  let resumed = false;
  let handedOff = shouldHandoff;
  let followUpSent = false;

  try {
    options.onStatus?.(`Starting ${detected.label} ACP (${options.model})...`);
    const init = await client.initialize();
    const mcpServers: AcpMcpServerConfig[] = [
      {
        name: "ash",
        command: process.execPath,
        args: buildMcpArgs(options, sessionId),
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
          mcpServers[0]!.args = buildMcpArgs(options, sessionId);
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

    const promptText = buildTriagePrompt({
      programSlug: options.programSlug,
      project: options.project,
      audit: options.audit,
      demoRecipe: activeRecipe,
      runnerBackend: options.sandboxBackend,
      handoffTranscript: resumed ? undefined : handoffTranscript,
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

    options.acpStore.updateSessionStatus(sessionId, "completed", {
      acpSessionId: activeAcpSessionId,
      lastCommitSha: options.commitSha,
    });

    const finalSession = options.acpStore.getSession(sessionId)!;
    return {
      session: finalSession,
      audit: options.audit,
      recommendation: state.recForSession,
      acpChecks: state.checks,
      missingAcpChecks: state.missing,
      resumed,
      handedOff,
      followUpSent,
      assistantText: assistantBuffer.trim(),
    };
  } catch (err) {
    options.acpStore.updateSessionStatus(sessionId, "error", {
      lastCommitSha: options.commitSha,
    });
    throw err;
  } finally {
    await client.close();
  }
}
