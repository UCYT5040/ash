import { randomUUID } from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import {
  CheckEvidenceSchema,
  checkSeveritySchema,
  checkStatusSchema,
  demoExpectationSchema,
  demoLaunchModeSchema,
  DemoRecipeSchema,
  demoRecipeConfidenceSchema,
  FlagDispositionSchema,
  globalCheckReportCategorySchema,
  globalCheckReportTriggerSchema,
  recommendationDecisionSchema,
  RecommendationSchema,
  type AriProject,
  type DemoRecipe,
  type GlobalCheckReportCreate,
} from "@ash/shared";
import type { AuditStore } from "../audit/types";
import { ACP_CHECK_SPECS, getAcpCheckSpec } from "../checks/acp/specs";
import type { RepoHandle } from "../checks/types";
import type { CoordinatorClient } from "../coordinator/client";
import type { BrowserScriptStore } from "../runner/browser-scripts";
import { formatDemoRecipeForAcp } from "../runner/detect-recipe";
import type { CommandRunner } from "../runner/types";
import type { AcpStore } from "./store";

const DEFAULT_READ_MAX_BYTES = 64 * 1024;
const DEFAULT_LIST_LIMIT = 500;

export interface AshMcpServerDeps {
  programSlug: string;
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
        text: typeof data === "string" ? data : JSON.stringify(data, null, 2),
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
        ...spec,
        result: recordedAcpChecks.get(spec.id) ?? null,
      }));
      const reviewerComments = deps.coordinatorClient
        ? await deps.coordinatorClient
            .listReviewerComments(deps.programSlug, deps.projectId)
            .catch(() => [])
        : [];

      const payload = {
        programSlug: deps.programSlug,
        projectId: deps.projectId,
        sessionId: deps.sessionId,
        commitSha: deps.commitSha,
        project: deps.project
          ? {
              ship: deps.project.ship,
              hours: deps.project.hours,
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
                ...d,
                text: d.text.slice(0, 500),
                markdown: d.markdown.slice(0, 500),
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
              checks: latestAudit.bundle.checks,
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
    "read_repo_file",
    "Read a UTF-8 file from the submission repository (path-traversal guarded).",
    {
      path: z.string().min(1).describe("Repository-relative file path"),
      maxBytes: z.number().int().positive().max(512 * 1024).optional().describe("Max bytes to return"),
    },
    async ({ path: relPath, maxBytes }) => {
      if (!deps.repo) {
        return errorResult("Repository is not available for this MCP session.");
      }
      const exists = await deps.repo.hasFile(relPath);
      if (!exists) {
        return errorResult(`File not found in repository: ${relPath}`);
      }
      const content = await deps.repo.readFile(relPath);
      const cap = maxBytes ?? DEFAULT_READ_MAX_BYTES;
      const buf = Buffer.from(content, "utf8");
      const truncated = buf.byteLength > cap;
      const output = truncated ? buf.subarray(0, cap).toString("utf8") : content;

      recordTool(
        "read_repo_file",
        relPath,
        `${Math.min(buf.byteLength, cap)} bytes${truncated ? " (truncated)" : ""}`,
      );
      return textResult({
        path: relPath,
        bytes: buf.byteLength,
        truncated,
        content: output,
      });
    },
  );

  server.tool(
    "run_command",
    "Run a command against the submission repository inside the configured CommandRunner sandbox (Podman/Docker/Bottles/explicit host).",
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

      recordTool(
        "run_command",
        `[${deps.runner.backend}] ${command}`,
        `exit=${result.exitCode} (${result.durationMs}ms)`,
      );
      return textResult(result);
    },
  );

  server.tool(
    "set_demo_recipe",
    "Save or override the project's DemoRecipe (source is recorded as 'acp'). Only override a high-confidence deterministic recipe if it is wrong or broken.",
    {
      kind: z.enum(["live-url", "local", "other"]),
      confidence: demoRecipeConfidenceSchema.optional(),
      launchMode: demoLaunchModeSchema.optional(),
      url: z.string().url().optional(),
      cwd: z.string().optional(),
      installCmd: z.string().optional(),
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
    "Record the outcome of one ACP check (from get_submission_context.acpChecks). Fulfill all ACP checks before calling submit_recommendation.",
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
    "submit_recommendation",
    "Submit the final immutable triage Recommendation (approval justification, changes requested, or rejection note + flag dispositions). Fulfill all ACP checks via record_acp_check first.",
    {
      decision: recommendationDecisionSchema,
      confidence: z.number().min(0).max(1).optional(),
      summary: z.string().min(1),
      draftNote: z.string(),
      internalNote: z.string().optional(),
      technicalFeatures: z.string().optional(),
      deflateSeconds: z.number().nonnegative().nullable().optional(),
      deflationReason: z.string().optional(),
      demoExpectation: demoExpectationSchema,
      flagDispositions: z.array(FlagDispositionSchema),
      customFields: z.record(z.union([z.string(), z.boolean(), z.array(z.string())])).optional(),
      checks: z.array(z.boolean()).optional(),
    },
    async (args) => {
      const recommendation = RecommendationSchema.parse({
        recommendationId: randomUUID(),
        projectId: deps.projectId,
        programSlug: deps.programSlug,
        commitSha: deps.commitSha,
        sessionId: deps.sessionId,
        createdAt: new Date().toISOString(),
        ...args,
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
