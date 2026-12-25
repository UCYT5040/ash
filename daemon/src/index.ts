#!/usr/bin/env bun
import { Command, CommanderError } from "commander";
import { readFileSync } from "node:fs";
import { registerAcpCommands } from "./cli/commands/acp";
import { registerAriCommands } from "./cli/commands/ari";
import { registerChecksCommands } from "./cli/commands/checks";
import { registerCoordinatorCommands } from "./cli/commands/coordinator";
import { registerDaemonCommands } from "./cli/commands/daemon";
import { registerDecisionsCommands } from "./cli/commands/decisions";
import { registerDemoCommands } from "./cli/commands/demo";
import { registerDoctorCommand } from "./cli/commands/doctor";
import { registerLoginCommands } from "./cli/commands/login";
import { registerMcpCommand } from "./cli/commands/mcp";
import { registerTriageCommand } from "./cli/commands/triage";
import { createCliContext, type CliContext, type GlobalOptions } from "./cli/context";
import { OutputWriter } from "./cli/output";

function readVersion(): string {
  try {
    const pkgPath = new URL("../package.json", import.meta.url);
    const parsed = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: unknown };
    return typeof parsed.version === "string" ? parsed.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

interface CodedError {
  code?: unknown;
  exitCode?: unknown;
  message?: unknown;
}

function classifyError(err: unknown): { code: string; message: string; exitCode: number } {
  if (err instanceof CommanderError) {
    return {
      code: "USAGE_ERROR",
      message: err.message.replace(/^error:\s*/i, ""),
      exitCode: err.exitCode === 0 ? 0 : 2,
    };
  }

  if (typeof err === "object" && err !== null) {
    const coded = err as CodedError;
    const message =
      err instanceof Error
        ? err.message
        : typeof coded.message === "string"
          ? coded.message
          : String(err);
    const code = typeof coded.code === "string" ? coded.code : "ERROR";
    const exitCode =
      typeof coded.exitCode === "number" && Number.isInteger(coded.exitCode)
        ? coded.exitCode
        : 1;
    return { code, message, exitCode };
  }

  return {
    code: "ERROR",
    message: String(err),
    exitCode: 1,
  };
}

async function main(): Promise<void> {
  const version = readVersion();
  const program = new Command();

  program
    .name("ash")
    .description("Automated Submission Helper CLI for Hack Club's Ari review platform")
    .version(version)
    .option("--json", "output structured JSON to stdout")
    .option("--base-url <url>", "override the Ari base URL")
    .option("--config <path>", "override the config.json file path")
    .exitOverride()
    .configureOutput({
      outputError: () => {
        // Suppress Commander's direct stderr write so the top-level error handler formats it consistently.
      },
    });

  let cachedContext: CliContext | undefined;
  const getContext = (): CliContext => {
    if (!cachedContext) {
      const globalOpts = program.opts<GlobalOptions>();
      cachedContext = createCliContext(globalOpts, `ash-cli/${version}`);
    }
    return cachedContext;
  };

  registerLoginCommands(program, getContext);
  registerDecisionsCommands(program, getContext);
  registerDemoCommands(program, getContext);
  registerAcpCommands(program, getContext);
  registerCoordinatorCommands(program, getContext);
  registerDaemonCommands(program, getContext, version);
  registerMcpCommand(program, getContext);
  registerTriageCommand(program, getContext);
  registerDoctorCommand(program, getContext);
  registerAriCommands(program, getContext);
  registerChecksCommands(program, getContext);

  try {
    await program.parseAsync(process.argv);
  } catch (err) {
    if (
      err instanceof CommanderError &&
      (err.code === "commander.helpDisplayed" ||
        err.code === "commander.help" ||
        err.code === "commander.version")
    ) {
      process.exitCode = 0;
      return;
    }

    const classified = classifyError(err);
    const wantsJson =
      cachedContext?.output.json ??
      (process.argv.includes("--json") || Boolean(program.opts<GlobalOptions>().json));
    const writer = cachedContext?.output ?? new OutputWriter({ json: wantsJson });
    writer.formatError(classified);
    process.exitCode = classified.exitCode;
  }
}

await main();
