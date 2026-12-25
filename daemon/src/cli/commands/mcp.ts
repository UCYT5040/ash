import type { Command } from "commander";
import { runStdioMcpServer } from "../../acp/mcp-server";
import { openLocalRepo } from "../../checks/repo";
import type { RepoHandle } from "../../checks/types";
import {
  resolveRunnerConfig,
  runnerBackendSchema,
  type RunnerBackendOption,
} from "../../config/store";
import { resolveBottlesRunner, resolveCommandRunner } from "../../runner/resolve";
import type { CommandRunner } from "../../runner/types";
import { UsageError, type CliContext } from "../context";

interface McpCommandOptions {
  program: string;
  project: string;
  session: string;
  commit?: string;
  repo?: string;
  sandbox?: string;
  bottle?: string;
  offline?: boolean;
}

function parseSandbox(raw: string | undefined): RunnerBackendOption | undefined {
  if (raw === undefined) return undefined;
  const parsed = runnerBackendSchema.safeParse(raw);
  if (!parsed.success) {
    throw new UsageError(
      `--sandbox must be "auto", "podman", "docker", "bottles", or "host" (got "${raw}").`,
    );
  }
  return parsed.data;
}

export function registerMcpCommand(
  program: Command,
  getContext: () => CliContext,
): void {
  program
    .command("mcp")
    .description("Run the ASH stdio MCP server for an ACP agent triage session")
    .requiredOption("--program <slug>", "Ari program slug/ID")
    .requiredOption("--project <id>", "Ari submission/project ID")
    .requiredOption("--session <id>", "ASH ACP session ID")
    .option("--commit <sha>", "commit SHA for this audit/session")
    .option("--repo <localPath>", "local repository checkout path")
    .option("--sandbox <backend>", "CommandRunner backend: auto, podman, docker, bottles, or host")
    .option("--bottle <name>", "Bottles bottle name (for --sandbox bottles)")
    .option("--offline", "skip fetching live Ari project metadata")
    .action(async (opts: McpCommandOptions) => {
      const ctx = getContext();
      const config = await ctx.loadConfig();
      const runnerConfig = resolveRunnerConfig(config);
      const backendOverride = parseSandbox(opts.sandbox);

      let repo: RepoHandle | null = null;
      if (opts.repo) {
        repo = await openLocalRepo(opts.repo);
      }

      let project = null;
      if (!opts.offline) {
        try {
          const adapter = await ctx.getAriAdapter();
          project = await adapter.getProject(opts.program, opts.project);
        } catch (err) {
          ctx.output.warn(
            `Could not fetch live Ari project metadata: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      let runner: CommandRunner | null = null;
      let runnerReason: string | undefined;
      try {
        const requested = backendOverride ?? runnerConfig.backend;
        runner =
          requested === "bottles"
            ? await resolveBottlesRunner({
                backendOverride,
                bottleNameOverride: opts.bottle,
                runnerConfig,
              })
            : resolveCommandRunner({ backendOverride, runnerConfig });
      } catch (err) {
        runnerReason = err instanceof Error ? err.message : String(err);
      }

      const commitSha =
        opts.commit?.trim() ||
        repo?.commitSha ||
        project?.evidence.commits[0]?.hash ||
        "unknown";

      const auditStore = ctx.openAuditStore();
      const acpStore = ctx.openAcpStore();
      const browserScriptStore = ctx.openBrowserScriptStore();
      const coordRes = !opts.offline
        ? await ctx.getCoordinatorClient().catch(() => null)
        : null;

      const cleanup = () => {
        auditStore.close();
        acpStore.close();
        browserScriptStore.close();
      };

      process.once("SIGINT", () => {
        cleanup();
        process.exit(0);
      });
      process.once("SIGTERM", () => {
        cleanup();
        process.exit(0);
      });

      try {
        await runStdioMcpServer({
          programSlug: opts.program,
          projectId: opts.project,
          sessionId: opts.session,
          commitSha,
          project,
          repo,
          runner,
          runnerReason,
          auditStore,
          acpStore,
          browserScriptStore,
          coordinatorClient: coordRes?.client ?? null,
        });
      } catch (err) {
        cleanup();
        throw err;
      }
    });
}
