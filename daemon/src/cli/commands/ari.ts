import type {
  AriProgramQueue,
  AriProject,
  AriProjectMakers,
  AriProjectReadme,
  AriProjectTimeline,
  AriTrack,
} from "@ash/shared";
import type { Command } from "commander";
import { parseProjectTarget } from "../../ari/adapter";
import { UsageError, type CliContext } from "../context";
import { formatDuration, formatTable, truncate } from "../output";

interface DumpOptions {
  raw?: boolean;
  node?: string;
}

interface InspectOptions {
  program?: string;
  full?: boolean;
}

interface QueueCommandOptions {
  program?: string;
  page?: string;
  sort?: string;
  track?: string;
}

interface FullProjectResult {
  project: AriProject;
  timeline?: AriProjectTimeline;
  makers?: AriProjectMakers;
  readme?: AriProjectReadme;
  subresourceErrors?: Record<string, string>;
}

function parsePositiveInt(raw: string, flagName: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new UsageError(`${flagName} must be a positive integer (got "${raw}").`);
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new UsageError(`${flagName} must be a positive integer (got "${raw}").`);
  }
  return value;
}

function parseNonNegativeInt(raw: string, flagName: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new UsageError(`${flagName} must be a non-negative integer (got "${raw}").`);
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new UsageError(`${flagName} must be a non-negative integer (got "${raw}").`);
  }
  return value;
}

function formatQueueHuman(program: string, queue: AriProgramQueue): string {
  const lines: string[] = [];
  if (queue.rows.length === 0) {
    lines.push(`No submissions in queue for "${program}".`);
  } else {
    const rows = queue.rows.map((row) => [
      row.id,
      truncate(row.title, 36),
      truncate(row.author, 20),
      formatDuration(row.evidenceSeconds),
      row.track,
      row.status,
      row.claim ? (row.claim.mine ? "mine" : row.claim.byName) : "-",
    ]);
    lines.push(formatTable(["ID", "TITLE", "AUTHOR", "TIME", "TRACK", "STATUS", "CLAIM"], rows));
  }
  lines.push("");
  lines.push(
    `Program: ${program} | Page ${queue.page + 1} | Showing ${queue.rows.length} of ${queue.total} | Sort: ${queue.sort}${queue.track ? ` | Track: ${queue.track}` : ""}`,
  );
  return lines.join("\n");
}

function formatProjectHuman(result: FullProjectResult): string {
  const { project } = result;
  const { ship, hours, evidence, warnings } = project;
  const lines: string[] = [
    `${ship.title} (${ship.id})`,
    `Status: ${ship.status} | Track: ${ship.track} | Version: ${ship.version}${ship.priority ? " | PRIORITY" : ""}`,
    `Author: ${ship.author}${ship.authorSlackId ? ` (${ship.authorSlackId})` : ""} | Submitted: ${ship.ago}`,
    `Repo: ${ship.repoUrl}`,
  ];

  if (ship.demoUrl) {
    lines.push(`Demo: ${ship.demoUrl}`);
  }
  if (ship.description) {
    lines.push(`Description: ${truncate(ship.description.replace(/\s+/g, " ").trim(), 200)}`);
  }

  lines.push("");
  lines.push("Hours:");
  lines.push(
    `  Hackatime: ${formatDuration(hours.hackatimeSeconds)} | Devlogs: ${formatDuration(hours.devlogSeconds)} | Lapse: ${formatDuration(hours.lapseSeconds)} | Program: ${formatDuration(hours.programSeconds)}`,
  );
  if (hours.afterLastCommitSeconds > 0 || hours.aiDiscountedSeconds > 0) {
    lines.push(
      `  After last commit: ${formatDuration(hours.afterLastCommitSeconds)} | AI discounted: ${formatDuration(hours.aiDiscountedSeconds)}`,
    );
  }

  lines.push("");
  lines.push(
    `Evidence: ${evidence.commits.length} commit(s), ${evidence.devlogs.length} devlog(s), ${evidence.clips.length} clip(s)`,
  );

  if (project.collaborators && project.collaborators.length > 0) {
    const names = project.collaborators.map((c) => c.name).join(", ");
    lines.push(`Collaborators: ${names}`);
  }

  if (warnings.length > 0) {
    lines.push("");
    lines.push(`Warnings (${warnings.length}):`);
    for (const warning of warnings) {
      lines.push(`  [${warning.severity}] ${warning.title}: ${warning.what}`);
    }
  }

  if (result.timeline || result.makers || result.readme) {
    lines.push("");
    lines.push("Sub-resources:");
    if (result.timeline) {
      lines.push(`  Timeline: ${result.timeline.items.length} event(s)`);
    }
    if (result.makers) {
      lines.push(
        `  Makers: ${result.makers.makers.map((m) => m.name).join(", ") || "(none)"}`,
      );
    }
    if (result.readme) {
      lines.push(
        result.readme.ok
          ? `  README: ${result.readme.html.length} chars (HTML)`
          : `  README: unavailable (${result.readme.message})`,
      );
    }
  }

  if (result.subresourceErrors && Object.keys(result.subresourceErrors).length > 0) {
    lines.push("");
    lines.push("Sub-resource errors:");
    for (const [name, message] of Object.entries(result.subresourceErrors)) {
      lines.push(`  ${name}: ${message}`);
    }
  }

  return lines.join("\n");
}

export function registerAriCommands(
  program: Command,
  getContext: () => CliContext,
): void {
  const ari = program.command("ari").description("Inspect Ari data endpoints, queues, and submissions");

  ari
    .command("dump <path>")
    .description("Fetch and unflatten a SvelteKit __data.json endpoint from Ari")
    .option("--raw", "output raw __data.json payload before devalue.unflatten")
    .option("--node <index>", "output only a specific decoded node index")
    .action(async (routePath: string, opts: DumpOptions) => {
      const ctx = getContext();
      const adapter = await ctx.getAriAdapter();

      if (opts.raw && opts.node !== undefined) {
        throw new UsageError("--raw and --node cannot be used together.");
      }

      if (opts.raw) {
        const res = await adapter.fetchRawData(routePath);
        ctx.output.rawJson(res.raw);
        return;
      }

      const res = await adapter.fetchDataNodes(routePath);
      if (opts.node !== undefined) {
        const index = parseNonNegativeInt(opts.node, "--node");
        const node = res.nodes[index];
        if (!node) {
          throw new UsageError(
            `Node index ${index} out of range (response has ${res.nodes.length} node(s)).`,
          );
        }
        ctx.output.rawJson(node);
        return;
      }

      ctx.output.rawJson({
        url: res.url,
        nodes: res.nodes,
        merged: res.merged,
      });
    });

  ari
    .command("inspect <id>")
    .description("Inspect a submission review payload (<id>, <program>/<id>, or full Ari URL)")
    .option("-p, --program <slug>", "program slug (falls back to config.defaultProgram)")
    .option("--full", "also fetch timeline, maker, and readme sub-resources")
    .action(async (targetInput: string, opts: InspectOptions) => {
      const ctx = getContext();
      const [config, baseUrl, adapter] = await Promise.all([
        ctx.loadConfig(),
        ctx.getBaseUrl(),
        ctx.getAriAdapter(),
      ]);

      const defaultProgram = opts.program?.trim() || config.defaultProgram;
      const target = parseProjectTarget(targetInput, defaultProgram, baseUrl);
      const project = await adapter.getProject(target.program, target.id);

      if (!opts.full) {
        ctx.output.data(project, (proj) => formatProjectHuman({ project: proj }));
        return;
      }

      const [timelineRes, makersRes, readmeRes] = await Promise.allSettled([
        adapter.getTimeline(target.program, target.id),
        adapter.getMakers(target.program, target.id),
        adapter.getReadme(target.program, target.id),
      ]);

      const full: FullProjectResult = { project };
      const subresourceErrors: Record<string, string> = {};

      if (timelineRes.status === "fulfilled") {
        full.timeline = timelineRes.value;
      } else {
        subresourceErrors.timeline =
          timelineRes.reason instanceof Error ? timelineRes.reason.message : String(timelineRes.reason);
      }

      if (makersRes.status === "fulfilled") {
        full.makers = makersRes.value;
      } else {
        subresourceErrors.makers =
          makersRes.reason instanceof Error ? makersRes.reason.message : String(makersRes.reason);
      }

      if (readmeRes.status === "fulfilled") {
        full.readme = readmeRes.value;
      } else {
        subresourceErrors.readme =
          readmeRes.reason instanceof Error ? readmeRes.reason.message : String(readmeRes.reason);
      }

      if (Object.keys(subresourceErrors).length > 0) {
        full.subresourceErrors = subresourceErrors;
        for (const [name, message] of Object.entries(subresourceErrors)) {
          ctx.output.warn(`Failed to fetch ${name}: ${message}`);
        }
      }

      ctx.output.data(full, formatProjectHuman);
    });

  ari
    .command("queue")
    .description("List submissions waiting in a program's review queue")
    .option("-p, --program <slug>", "program slug (falls back to config.defaultProgram)")
    .option("--page <n>", "1-based page number")
    .option("--sort <order>", "sort order: oldest or hours")
    .option("--track <track>", "filter by track: software or hardware")
    .action(async (opts: QueueCommandOptions) => {
      const ctx = getContext();
      const [config, adapter] = await Promise.all([ctx.loadConfig(), ctx.getAriAdapter()]);

      const programSlug = opts.program?.trim() || config.defaultProgram;
      if (!programSlug) {
        throw new UsageError(
          "Program is required. Pass -p <program> or set defaultProgram in config.json.",
        );
      }

      const page = opts.page !== undefined ? parsePositiveInt(opts.page, "--page") : undefined;

      let sort: "oldest" | "hours" | undefined;
      if (opts.sort !== undefined) {
        if (opts.sort !== "oldest" && opts.sort !== "hours") {
          throw new UsageError(`--sort must be "oldest" or "hours" (got "${opts.sort}").`);
        }
        sort = opts.sort;
      }

      let track: AriTrack | undefined;
      if (opts.track !== undefined) {
        if (opts.track !== "software" && opts.track !== "hardware") {
          throw new UsageError(`--track must be "software" or "hardware" (got "${opts.track}").`);
        }
        track = opts.track;
      }

      const queue = await adapter.getQueue(programSlug, { page, sort, track });
      ctx.output.data(queue, (q) => formatQueueHuman(programSlug, q));
    });
}
