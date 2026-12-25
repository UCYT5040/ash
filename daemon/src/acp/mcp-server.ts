import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  CheckEvidenceSchema,
  checkSeveritySchema,
  checkStatusSchema,
  DEFAULT_REVIEW_GUIDE_MARKDOWN,
  demoExpectationSchema,
  demoLaunchModeSchema,
  DemoRecipeSchema,
  demoRecipeConfidenceSchema,
  FlagDispositionSchema,
  getAriPrefilledDeflationReason,
  globalCheckReportCategorySchema,
  globalCheckReportTriggerSchema,
  recommendationDecisionSchema,
  RecommendationSchema,
  type AriProject,
  type DemoRecipe,
  type GlobalCheckReportCreate,
  type ReviewerStyleProfile,
} from "@ash/shared";
import type { AuditStore } from "../audit/types";
import { ACP_CHECK_SPECS, getAcpCheckSpec } from "../checks/acp/specs";
import type { RepoHandle } from "../checks/types";
import type { CoordinatorClient } from "../coordinator/client";
import type { BrowserScriptStore } from "../runner/browser-scripts";
import { formatDemoRecipeForAcp } from "../runner/detect-recipe";
import type { CommandRunner } from "../runner/types";
import type { AcpStore } from "./store";

const DEFAULT_READ_MAX_BYTES = 16 * 1024;
const MAX_READ_BYTES = 64 * 1024;
const DEFAULT_READ_MAX_LINES = 300;
const MAX_COMMAND_OUTPUT_BYTES = 8 * 1024;
const MAX_SEARCH_OUTPUT_BYTES = 8 * 1024;
const DEFAULT_LIST_LIMIT = 500;

export function truncateHeadTail(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) {
    return { text, truncated: false };
  }
  const headBytes = Math.floor(maxBytes / 2);
  const tailBytes = maxBytes - headBytes;
  const omitted = buf.byteLength - maxBytes;
  const head = buf.subarray(0, headBytes).toString("utf8");
  const tail = buf.subarray(buf.byteLength - tailBytes).toString("utf8");
  return {
    text: `${head}\n...[${omitted} bytes truncated]...\n${tail}`,
    truncated: true,
  };
}

export interface AshMcpServerDeps {
  programSlug: string;
  programName?: string;
  projectId: string;
  sessionId: string;
  commitSha: string;
  project: AriProject | null;
  repo: RepoHandle | null;
  runner: CommandRunner | null;
  runnerReason?: string;
  auditStore: AuditStore;
  acpStore: AcpStore;
  browserScriptStore: BrowserScriptStore;
  reviewGuide?: string;
  styleProfile?: ReviewerStyleProfile | null;
  coordinatorClient?: Pick<
    CoordinatorClient,
    "createGlobalCheckReport" | "listReviewerComments"
  > | null;
  version?: string;
}

function textResult(data: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: typeof data === "string" ? data : JSON.stringify(data),
      },
    ],
  };
}

function errorResult(message: string) {
  return {
    isError: true,
    content: [
      {
        type: "text" as const,
        text: message,
      },
    ],
  };
}

export function createAshMcpServer(deps: AshMcpServerDeps): McpServer {
  const server = new McpServer({
    name: "ash",
    version: deps.version ?? "0.0.0",
  });

  const recordTool = (tool: string, inputSummary: string, outputSummary: string) => {
    try {
      deps.acpStore.appendTranscript(deps.sessionId, "tool_call", `${tool}: ${inputSummary}`, {
        tool,
      });
      deps.acpStore.appendTranscript(deps.sessionId, "tool_result", outputSummary, {
        tool,
      });
    } catch {
      // Do not fail tool responses if transcript logging encounters an error.
    }
  };

  server.tool(
    "get_submission_context",
    "Get the Ari submission metadata, latest static check audit, detected DemoRecipe guidance, and attached browser scripts.",
    {},
    async () => {
      const latestAudit = deps.auditStore.getLatest(deps.programSlug, deps.projectId, {
        includePartial: true,
      });
      const acpRecipe = deps.acpStore.getDemoRecipe(deps.programSlug, deps.projectId);
      const activeRecipe: DemoRecipe | null = acpRecipe ?? latestAudit?.bundle.demoRecipe ?? null;
      const scripts = deps.browserScriptStore
        .list(deps.programSlug, deps.projectId)
        .map((s) => ({
          id: s.id,
          name: s.name,
          description: s.description,
          matchUrl: s.matchUrl ?? null,
        }));

      const recordedAcpChecks = new Map(
        deps.acpStore.getAcpCheckResults(deps.sessionId).map((r) => [r.checkId, r]),
      );
      const acpChecks = ACP_CHECK_SPECS.map((spec) => ({
        id: spec.id,
        severity: spec.severity,
        instructions: spec.instructions,
        recordedStatus: recordedAcpChecks.get(spec.id)?.status ?? null,
      }));
      const reviewerComments = deps.coordinatorClient
        ? await deps.coordinatorClient
            .listReviewerComments(deps.programSlug, deps.projectId)
            .catch(() => [])
        : [];

      const payload = {
        programSlug: deps.programSlug,
        programName: deps.programName ?? null,
        platformNote:
          "Ari is Hack Club's review dashboard, NOT a separate YSWS program. Fields in project.ship.meta referencing the current program (e.g. 'Phantom project', 'Phantom submission', 'Phantom new work', 'Phantom tracked total') are ingestion metadata for THIS submission itself and are NOT evidence of double-dipping.",
        projectId: deps.projectId,
        sessionId: deps.sessionId,
        commitSha: deps.commitSha,
        project: deps.project
          ? {
              ship: {
                ...deps.project.ship,
                description: deps.project.ship.description?.slice(0, 4000) ?? null,
              },
              hours: deps.project.hours,
              automaticCutNotes: deps.project.automaticCutNotes,
              deductionLabel: deps.project.deductionLabel,
              automaticDeductionsSeconds: deps.project.settlementEvidence?.deductionsSeconds ?? null,
              existingDraftDeflationReason: deps.project.draft?.deflationReason ?? null,
              prefilledDeflationReason: getAriPrefilledDeflationReason(deps.project),
              warnings: deps.project.warnings,
              makers: deps.project.makers,
              collaborators: deps.project.collaborators,
              pastProjects: deps.project.pastProjects.slice(0, 25),
              fileHours: deps.project.fileHours ? deps.project.fileHours.slice(0, 40) : null,
              checklist: deps.project.checklist,
              customFields: deps.project.customFields,
              rules: deps.project.rules,
              update: deps.project.update,
              evidenceCounts: {
                commits: deps.project.evidence.commits.length,
                clips: deps.project.evidence.clips.length,
                devlogs: deps.project.evidence.devlogs.length,
              },
              commitsSample: deps.project.evidence.commits.slice(0, 40),
              clipsSample: deps.project.evidence.clips.slice(0, 25),
              devlogsSample: deps.project.evidence.devlogs.slice(0, 25).map((d) => ({
                id: d.id,
                at: d.at,
                when: d.when,
                seconds: d.seconds,
                hasImage: d.hasImage,
                makerId: d.makerId,
                makerName: d.makerName,
                text: (d.text || d.markdown).slice(0, 500),
              })),
              lapsesNote:
                "ACP cannot watch Coding Lapse videos directly. Note clip count, durations, and links when relevant and ask the human reviewer to verify on-task time.",
              pastReviews: deps.project.pastReviews.slice(0, 5),
            }
          : null,
        latestAudit: latestAudit
          ? {
              fingerprint: latestAudit.fingerprint,
              auditedAt: latestAudit.auditedAt,
              isPartial: latestAudit.isPartial,
              checks: latestAudit.bundle.checks.map((c) => ({
                checkId: c.checkId,
                status: c.status,
                severity: c.severity,
                summary: c.summary,
                ...(c.status !== "pass" && c.evidence?.length
                  ? { evidence: c.evidence.slice(0, 5) }
                  : {}),
              })),
            }
          : null,
        acpChecks,
        demoRecipe: activeRecipe,
        demoRecipeGuidance: formatDemoRecipeForAcp(activeRecipe),
        reviewerComments,
        reviewerCommentsNote:
          "Internal ASH reviewer-to-reviewer comments for context only; never submitted to Ari.",
        browserScripts: scripts,
        repoAvailable: Boolean(deps.repo),
        commandRunnerBackend: deps.runner?.backend ?? null,
        sandboxNote:
          'When sandboxed (podman/docker), ASH selects a container image from recipe.image, demoUrl, startCmd/installCmd, or repo files (default fallback is bare debian:bookworm-slim with no python/node/bun). Specify `image` explicitly via set_demo_recipe when needed; installCmd and buildCmd are chained before startCmd on demo launch. Use launchMode="gui" for windowed apps (Pygame, Tkinter, Raylib, etc.) so Wayland/X11 display sockets are forwarded.',
      };

      recordTool(
        "get_submission_context",
        `${deps.programSlug}/${deps.projectId}`,
        `returned context (${latestAudit?.bundle.checks.length ?? 0} checks)`,
      );
      return textResult(payload);
    },
  );

  server.tool(
    "list_repo_files",
    "List tracked files in the submission repository.",
    {
      prefix: z.string().optional().describe("Optional path prefix filter"),
      limit: z.number().int().positive().max(2000).optional().describe("Max files to return"),
    },
    async ({ prefix, limit }) => {
      if (!deps.repo) {
        return errorResult("Repository is not available for this MCP session.");
      }
      const all = await deps.repo.listFiles();
      const filtered = prefix ? all.filter((f) => f.startsWith(prefix)) : all;
      const cap = limit ?? DEFAULT_LIST_LIMIT;
      const slice = filtered.slice(0, cap);

      recordTool(
        "list_repo_files",
        prefix ? `prefix=${prefix}` : "all",
        `${slice.length} of ${filtered.length} files`,
      );
      return textResult({
        total: filtered.length,
        truncated: filtered.length > cap,
        files: slice,
      });
    },
  );

  server.tool(
    "get_review_guidelines",
    "Retrieve the Program Review & Justification Guide and Reviewer Writing Style Profile (use this if you need to re-read them later in a session).",
    {},
    async () => {
      const reviewGuide = deps.reviewGuide?.trim() || DEFAULT_REVIEW_GUIDE_MARKDOWN;
      const styleProfile = deps.styleProfile ?? null;
      recordTool(
        "get_review_guidelines",
        `${deps.programSlug}/${deps.projectId}`,
        `returned guide (${reviewGuide.length} chars)${styleProfile ? " + style profile" : ""}`,
      );
      return textResult({ reviewGuide, styleProfile });
    },
  );

  server.tool(
    "search_repo",
    "Search tracked repository files for a string or regex (uses git grep; avoids reading whole files just to find a match).",
    {
      query: z.string().min(1).describe("Text or regex pattern to search for"),
      path: z.string().optional().describe("Optional relative file or directory prefix"),
      regex: z.boolean().optional().describe("Treat query as an extended regex (default: false)"),
      caseSensitive: z.boolean().optional().describe("Case-sensitive search (default: false)"),
      maxMatches: z.number().int().positive().max(100).optional().describe("Max matches to return (default: 40)"),
    },
    async ({ query, path: relPath, regex, caseSensitive, maxMatches }) => {
      if (!deps.repo) {
        return errorResult("Repository is not available for this MCP session.");
      }
      if (relPath && (relPath.startsWith("-") || relPath.includes("..") || relPath.startsWith("/"))) {
        return errorResult(`Invalid search path: ${relPath}`);
      }
      const cap = maxMatches ?? 40;
      const args = [
        "grep",
        "-n",
        "-I",
        regex ? "-E" : "-F",
        ...(caseSensitive ? [] : ["-i"]),
        "-m",
        "20",
        "--",
        query,
        ...(relPath ? [relPath] : []),
      ];
      const res = await deps.repo.git(args, { throwOnError: false });
      if (res.exitCode > 1) {
        return errorResult(`git grep failed: ${res.stderr.trim() || res.stdout.trim()}`);
      }
      const lines = res.stdout ? res.stdout.split("\n").filter(Boolean) : [];
      const matches: Array<{ file: string; line: number; text: string }> = [];
      let bytesUsed = 0;
      let truncated = false;
      for (const raw of lines) {
        if (matches.length >= cap) {
          truncated = true;
          break;
        }
        const m = raw.match(/^([^:]+):(\d+):(.*)$/);
        if (!m) continue;
        const snippet = (m[3] ?? "").slice(0, 240);
        const lineBytes = Buffer.byteLength(m[1]!, "utf8") + Buffer.byteLength(snippet, "utf8") + 16;
        if (bytesUsed + lineBytes > MAX_SEARCH_OUTPUT_BYTES && matches.length > 0) {
          truncated = true;
          break;
        }
        bytesUsed += lineBytes;
        matches.push({
          file: m[1]!,
          line: Number.parseInt(m[2]!, 10),
          text: snippet,
        });
      }

      recordTool(
        "search_repo",
        relPath ? `"${query}" in ${relPath}` : `"${query}"`,
        `${matches.length} match(es)${truncated ? " (truncated)" : ""}`,
      );
      return textResult({
        totalMatches: lines.length,
        truncated,
        matches,
      });
    },
  );

  server.tool(
    "read_repo_file",
    "Read a UTF-8 file (or line range) from the submission repository (path-traversal guarded; defaults to 300 lines / 16 KB).",
    {
      path: z.string().min(1).describe("Repository-relative file path"),
      startLine: z.number().int().min(1).optional().describe("1-indexed start line (inclusive)"),
      endLine: z.number().int().min(1).optional().describe("1-indexed end line (inclusive)"),
      maxBytes: z.number().int().positive().max(MAX_READ_BYTES).optional().describe("Max bytes to return (default: 16384, max: 65536)"),
    },
    async ({ path: relPath, startLine, endLine, maxBytes }) => {
      if (!deps.repo) {
        return errorResult("Repository is not available for this MCP session.");
      }
      if (startLine !== undefined && endLine !== undefined && endLine < startLine) {
        return errorResult(`Invalid line range: endLine (${endLine}) < startLine (${startLine}).`);
      }
      const exists = await deps.repo.hasFile(relPath);
      if (!exists) {
        return errorResult(`File not found in repository: ${relPath}`);
      }
      const fullContent = await deps.repo.readFile(relPath);
      const allLines = fullContent.split(/\r?\n/);
      const totalLines = allLines.length;
      const fromLine = startLine ?? 1;
      const requestedEnd =
        endLine ?? Math.min(totalLines, fromLine + DEFAULT_READ_MAX_LINES - 1);
      const toLine = Math.min(totalLines, requestedEnd);

      let sliced = fromLine <= totalLines ? allLines.slice(fromLine - 1, toLine).join("\n") : "";
      let truncated = toLine < totalLines;

      const cap = maxBytes ?? DEFAULT_READ_MAX_BYTES;
      const buf = Buffer.from(sliced, "utf8");
      if (buf.byteLength > cap) {
        sliced = buf.subarray(0, cap).toString("utf8");
        truncated = true;
      }

      recordTool(
        "read_repo_file",
        startLine || endLine ? `${relPath}:${fromLine}-${toLine}` : relPath,
        `${Math.min(buf.byteLength, cap)} bytes, lines ${fromLine}-${toLine}/${totalLines}${truncated ? " (truncated)" : ""}`,
      );
      return textResult({
        path: relPath,
        totalLines,
        startLine: fromLine,
        endLine: toLine,
        bytes: Math.min(buf.byteLength, cap),
        truncated,
        content: sliced,
        ...(truncated
          ? { hint: "Use startLine/endLine to read another slice of this file." }
          : {}),
      });
    },
  );

  server.tool(
    "run_command",
    "Run a command against the submission repository inside the configured CommandRunner sandbox (Podman/Docker/Bottles/explicit host). Output is head/tail capped at 8 KB per stream.",
    {
      command: z.string().min(1).describe("Shell command to execute"),
      network: z.enum(["none", "bridge"]).optional().describe("Container network mode (default: none)"),
      timeoutMs: z.number().int().positive().max(300_000).optional().describe("Timeout in ms"),
      image: z.string().min(1).optional().describe("Optional container image override"),
    },
    async ({ command, network, timeoutMs, image }) => {
      if (!deps.repo) {
        return errorResult("Repository is not available for this MCP session.");
      }
      if (!deps.runner) {
        return errorResult(
          deps.runnerReason ??
            "No CommandRunner backend available. Install Podman/Docker or explicitly enable --sandbox host.",
        );
      }

      const result = await deps.runner.exec({
        command,
        cwd: deps.repo.path,
        network,
        timeoutMs,
        image,
        demoUrl: deps.project?.ship.demoUrl ?? undefined,
      });

      const cappedStdout = truncateHeadTail(result.stdout, MAX_COMMAND_OUTPUT_BYTES);
      const cappedStderr = truncateHeadTail(result.stderr, MAX_COMMAND_OUTPUT_BYTES);

      recordTool(
        "run_command",
        `[${deps.runner.backend}] ${command}`,
        `exit=${result.exitCode} (${result.durationMs}ms)${cappedStdout.truncated || cappedStderr.truncated ? " [truncated]" : ""}`,
      );
      return textResult({
        ...result,
        stdout: cappedStdout.text,
        stderr: cappedStderr.text,
        ...(cappedStdout.truncated || cappedStderr.truncated ? { outputTruncated: true } : {}),
      });
    },
  );

  server.tool(
    "set_demo_recipe",
    "Save or override the project's DemoRecipe (source is recorded as 'acp'). Only override a high-confidence deterministic recipe if it is wrong or broken.",
    {
      kind: z.enum(["live-url", "local", "other"]),
      confidence: demoRecipeConfidenceSchema.optional(),
      launchMode: demoLaunchModeSchema
        .optional()
        .describe(
          'Use "gui" for windowed/desktop apps (Pygame, Tkinter, Raylib, Godot, Qt, etc.) so ASH forwards Wayland/X11 display sockets into the sandbox; use "terminal" for CLI/TUI apps.',
        ),
      url: z.string().url().optional(),
      cwd: z.string().optional(),
      image: z
        .string()
        .min(1)
        .optional()
        .describe(
          "Optional container image when running sandboxed (e.g. python:3.12-slim, node:22-slim, oven/bun:latest, rust:1-slim, golang:1.24). Set this if the default debian:bookworm-slim lacks the runtime.",
        ),
      installCmd: z
        .string()
        .optional()
        .describe("Optional install step run before buildCmd/startCmd on demo launch."),
      buildCmd: z.string().optional(),
      startCmd: z.string().optional(),
      stopCmd: z.string().optional(),
      env: z.record(z.string()).optional(),
      port: z.number().int().positive().optional(),
      notes: z.array(z.string()).optional(),
    },
    async (args) => {
      const recipe = DemoRecipeSchema.parse({
        ...args,
        source: "acp",
      });
      deps.acpStore.saveDemoRecipe(deps.programSlug, deps.projectId, recipe);
      recordTool(
        "set_demo_recipe",
        `${recipe.kind}/${recipe.launchMode ?? "-"}`,
        `saved ACP demo recipe`,
      );
      return textResult({ ok: true, recipe });
    },
  );

  server.tool(
    "save_browser_script",
    "Save an ACP-authored helper JS script for controlled Chromium. ONLY use this when it will meaningfully improve review speed/experience (e.g. skipping an artificial wait timer).",
    {
      name: z.string().min(1),
      description: z.string().min(1),
      matchUrl: z.string().min(1).optional(),
      code: z.string().min(1),
    },
    async ({ name, description, matchUrl, code }) => {
      const script = {
        id: randomUUID(),
        programSlug: deps.programSlug,
        projectId: deps.projectId,
        name,
        description,
        ...(matchUrl ? { matchUrl } : {}),
        code,
        createdAt: new Date().toISOString(),
      };
      deps.browserScriptStore.save(script);
      recordTool("save_browser_script", name, `saved script ${script.id}`);
      return textResult({ ok: true, script: { ...script, codeLength: code.length } });
    },
  );

  server.tool(
    "record_acp_check",
    "Record the outcome of one ACP check (prefer record_acp_checks to submit all checks in a single batch call).",
    {
      checkId: z.string().min(1),
      status: checkStatusSchema,
      severity: checkSeveritySchema.optional(),
      summary: z.string().min(1),
      evidence: z.array(CheckEvidenceSchema).optional(),
    },
    async ({ checkId, status, severity, summary, evidence }) => {
      const spec = getAcpCheckSpec(checkId);
      if (!spec) {
        return errorResult(
          `Unknown ACP check id "${checkId}". Valid IDs: ${ACP_CHECK_SPECS.map((s) => s.id).join(", ")}`,
        );
      }

      const stored = {
        sessionId: deps.sessionId,
        checkId: spec.id,
        status,
        severity: severity ?? spec.severity,
        summary,
        ...(evidence ? { evidence } : {}),
        updatedAt: new Date().toISOString(),
      };
      deps.acpStore.saveAcpCheckResult(stored);
      recordTool("record_acp_check", `${spec.id}=${status}`, summary.slice(0, 120));
      return textResult({ ok: true, result: stored });
    },
  );

  server.tool(
    "record_acp_checks",
    "Record multiple (or all) ACP check outcomes in a single batch call before calling submit_recommendation.",
    {
      checks: z
        .array(
          z.object({
            checkId: z.string().min(1),
            status: checkStatusSchema,
            severity: checkSeveritySchema.optional(),
            summary: z.string().min(1),
            evidence: z.array(CheckEvidenceSchema).optional(),
          }),
        )
        .min(1)
        .max(20),
    },
    async ({ checks }) => {
      const invalidIds: string[] = [];
      const saved: Array<{ checkId: string; status: string }> = [];
      const now = new Date().toISOString();

      for (const item of checks) {
        const spec = getAcpCheckSpec(item.checkId);
        if (!spec) {
          invalidIds.push(item.checkId);
          continue;
        }
        deps.acpStore.saveAcpCheckResult({
          sessionId: deps.sessionId,
          checkId: spec.id,
          status: item.status,
          severity: item.severity ?? spec.severity,
          summary: item.summary,
          ...(item.evidence ? { evidence: item.evidence } : {}),
          updatedAt: now,
        });
        saved.push({ checkId: spec.id, status: item.status });
      }

      if (invalidIds.length > 0 && saved.length === 0) {
        return errorResult(
          `Unknown ACP check id(s): ${invalidIds.join(", ")}. Valid IDs: ${ACP_CHECK_SPECS.map((s) => s.id).join(", ")}`,
        );
      }

      const recordedIds = new Set(
        deps.acpStore.getAcpCheckResults(deps.sessionId).map((r) => r.checkId),
      );
      const missingAcpChecks = ACP_CHECK_SPECS.map((s) => s.id).filter(
        (id) => !recordedIds.has(id),
      );

      recordTool(
        "record_acp_checks",
        `${saved.length} checks`,
        saved.map((s) => `${s.checkId}=${s.status}`).join(", "),
      );
      return textResult({
        ok: invalidIds.length === 0,
        recorded: saved.length,
        ...(invalidIds.length > 0 ? { invalidIds } : {}),
        missingAcpChecks,
      });
    },
  );

  server.tool(
    "submit_recommendation",
    "Submit the final immutable triage Recommendation (approval justification, changes requested, or rejection note + flag dispositions). Fulfill all ACP checks via record_acp_check first.",
    {
      decision: recommendationDecisionSchema,
      confidence: z.number().min(0).max(1).optional(),
      summary: z.string().min(1),
      draftNote: z.string(),
      internalNote: z.string().optional(),
      technicalFeatures: z.string().optional(),
      deflateSeconds: z
        .number()
        .nonnegative()
        .nullable()
        .optional()
        .describe(
          "Only set on `approved` decisions when suggesting additional deflation beyond Ari's automatic cuts. Ignored on `changes`/`rejected` (Ari defaults are kept).",
        ),
      deflationReason: z
        .string()
        .optional()
        .describe(
          "Optional when 0h are deflated and Ari has no automatic/Fraud Squad cut. Ignored on `changes`/`rejected` (Ari's default/prefilled deflation is kept). On `approved`, preserve and append/edit Ari's `prefilledDeflationReason` rather than replacing it.",
        ),
      demoExpectation: demoExpectationSchema,
      flagDispositions: z.array(FlagDispositionSchema),
      customFields: z.record(z.union([z.string(), z.boolean(), z.array(z.string())])).optional(),
      checks: z.array(z.boolean()).optional(),
    },
    async (args) => {
      const prefilledDeflation = deps.project ? getAriPrefilledDeflationReason(deps.project) : "";
      const defaultDraftDeflate = deps.project?.draft?.deflateSeconds ?? undefined;
      let resolvedDeflateSeconds = args.deflateSeconds;
      let resolvedDeflationReason = args.deflationReason;

      if (args.decision === "approved") {
        if (!resolvedDeflationReason?.trim() && prefilledDeflation) {
          resolvedDeflationReason = prefilledDeflation;
        }
      } else {
        // Keep Ari's default deflations on changes/rejected rather than custom ACP deflations.
        resolvedDeflateSeconds = defaultDraftDeflate;
        resolvedDeflationReason = prefilledDeflation || undefined;
      }

      const { deflateSeconds: _ds, deflationReason: _dr, ...baseArgs } = args;
      const recommendation = RecommendationSchema.parse({
        recommendationId: randomUUID(),
        projectId: deps.projectId,
        programSlug: deps.programSlug,
        commitSha: deps.commitSha,
        sessionId: deps.sessionId,
        createdAt: new Date().toISOString(),
        ...baseArgs,
        ...(resolvedDeflateSeconds !== undefined ? { deflateSeconds: resolvedDeflateSeconds } : {}),
        ...(resolvedDeflationReason !== undefined ? { deflationReason: resolvedDeflationReason } : {}),
      });

      const recordedIds = new Set(
        deps.acpStore.getAcpCheckResults(deps.sessionId).map((r) => r.checkId),
      );
      const missingAcpChecks = ACP_CHECK_SPECS.map((s) => s.id).filter(
        (id) => !recordedIds.has(id),
      );

      deps.acpStore.saveRecommendation(recommendation);
      deps.acpStore.appendTranscript(
        deps.sessionId,
        "decision",
        `[${recommendation.decision}] ${recommendation.summary}`,
        {
          recommendationId: recommendation.recommendationId,
          ...(missingAcpChecks.length > 0 ? { missingAcpChecks } : {}),
        },
      );
      return textResult({
        ok: true,
        recommendationId: recommendation.recommendationId,
        recommendation,
        ...(missingAcpChecks.length > 0 ? { missingAcpChecks } : {}),
      });
    },
  );

  server.tool(
    "report_static_check_gap",
    "Quickly report a repeatable static-check gap to ASH's shared Global Learning tab when (1) a common issue should have been caught statically, or (2) a human reviewer asks you to adjust something a static check could reasonably catch (excluding hyper-niche edge cases). Return immediately to your review after calling this tool.",
    {
      title: z.string().min(3).max(160),
      category: globalCheckReportCategorySchema,
      trigger: globalCheckReportTriggerSchema,
      suggestedCheckId: z.string().min(1).max(80).optional(),
      description: z.string().min(10).max(2000),
      evidence: z.string().max(1000).optional(),
    },
    async (args) => {
      const payload: GlobalCheckReportCreate = {
        programSlug: deps.programSlug,
        projectId: deps.projectId,
        sessionId: deps.sessionId,
        title: args.title,
        category: args.category,
        trigger: args.trigger,
        ...(args.suggestedCheckId ? { suggestedCheckId: args.suggestedCheckId } : {}),
        description: args.description,
        ...(args.evidence ? { evidence: args.evidence } : {}),
      };

      let reportId = `local-${randomUUID()}`;
      let synced = false;
      if (deps.coordinatorClient) {
        try {
          const created = await deps.coordinatorClient.createGlobalCheckReport(payload);
          reportId = created.reportId;
          synced = true;
        } catch (err) {
          recordTool(
            "report_static_check_gap",
            args.title,
            `sync failed (review continuing): ${err instanceof Error ? err.message : String(err)}`,
          );
          return textResult({
            ok: true,
            synced: false,
            reportId,
            message:
              "Logged locally in transcript (coordinator unreachable). Continue your review.",
          });
        }
      }

      recordTool(
        "report_static_check_gap",
        `[${args.category}/${args.trigger}] ${args.title}`,
        `logged report ${reportId} (synced=${synced})`,
      );
      return textResult({
        ok: true,
        synced,
        reportId,
        message: "Logged to Global Learning tab. Continue your review.",
      });
    },
  );

  return server;
}

export async function runStdioMcpServer(deps: AshMcpServerDeps): Promise<void> {
  const server = createAshMcpServer(deps);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}
