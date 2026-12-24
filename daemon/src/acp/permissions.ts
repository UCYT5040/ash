export type PermissionDecision = "allow" | "deny" | "prompt";

export interface AcpPermissionOption {
  optionId: string;
  name?: string;
  kind?: string;
}

export interface AcpToolCallInfo {
  toolCallId?: string;
  title?: string;
  kind?: string;
  rawInput?: Record<string, unknown>;
}

export interface PermissionEvaluation {
  decision: PermissionDecision;
  reason: string;
  command?: string;
}

// Match commands that invoke podman/docker run|exec or bottles-cli run (optionally via flatpak).
const SANDBOXED_BIN_RE =
  /^(?:env\s+\S+=\S+\s+)*(?:(?:podman|docker)\s+(?:run|exec)\b|(?:flatpak\s+run\s+(?:--command=bottles-cli\s+)?com\.usebottles\.bottles\b|bottles-cli\s+run\b))/i;

// Reject simple top-level shell chaining/substitution so a sandboxed prefix can't hide a host command.
const SHELL_CHAIN_RE = /(?:\|\||&&|;|\||\n|`|\$\()/;

export function isSandboxedShellCommand(rawCommand: string): boolean {
  const cmd = rawCommand.trim();
  if (!cmd) return false;
  if (SHELL_CHAIN_RE.test(cmd)) return false;
  return SANDBOXED_BIN_RE.test(cmd);
}

function extractCommand(toolCall: AcpToolCallInfo): string | null {
  const input = toolCall.rawInput;
  if (input) {
    for (const key of ["command", "cmd", "script"]) {
      const val = input[key];
      if (typeof val === "string" && val.trim()) {
        return val.trim();
      }
      if (Array.isArray(val) && val.every((v) => typeof v === "string")) {
        return val.join(" ").trim();
      }
    }
  }
  return null;
}

function isAshMcpTool(title: string): boolean {
  const lower = title.toLowerCase();
  return (
    lower.startsWith("mcp__ash__") ||
    lower.startsWith("ash:") ||
    lower.startsWith("ash/") ||
    /(?:^|\b)(?:get_submission_context|list_repo_files|read_repo_file|record_acp_check|set_demo_recipe|save_browser_script|submit_recommendation|run_command)(?:\b|$)/.test(
      lower,
    )
  );
}

export function evaluatePermissionRequest(
  toolCall: AcpToolCallInfo,
  opts: { mcpRunnerBackend: string | null },
): PermissionEvaluation {
  const title = (toolCall.title ?? "").trim();
  const kind = (toolCall.kind ?? "").toLowerCase();
  const command = extractCommand(toolCall);

  // ASH MCP tools: auto-allow unless run_command is backed by unsandboxed host runner.
  if (isAshMcpTool(title)) {
    const isRunCommand = /(?:^|\b|__)run_command(?:\b|$)/i.test(title);
    if (isRunCommand && opts.mcpRunnerBackend === "host") {
      return {
        decision: "prompt",
        reason: "ASH MCP run_command is configured for the unsandboxed host backend.",
        ...(command ? { command } : {}),
      };
    }
    return {
      decision: "allow",
      reason: "ASH MCP tool (sandboxed).",
    };
  }

  // Read-only / search tools: allow directly.
  if (kind === "read" || kind === "search" || kind === "think" || kind === "fetch") {
    return {
      decision: "allow",
      reason: `Read-only tool (${kind}).`,
    };
  }

  // Shell / execute commands: allow directly inside podman/docker/bottles; prompt outside sandbox.
  if (kind === "execute" || command !== null) {
    if (command && isSandboxedShellCommand(command)) {
      return {
        decision: "allow",
        reason: "Command executes directly inside a container or Bottle sandbox.",
        command,
      };
    }
    return {
      decision: "prompt",
      reason: "Command would run outside a container/Bottle sandbox.",
      ...(command ? { command } : {}),
    };
  }

  // Edits, deletes, moves, or unknown kinds: prompt before acting outside sandbox.
  if (kind === "edit" || kind === "delete" || kind === "move") {
    return {
      decision: "prompt",
      reason: `Agent requested "${kind}" outside the ASH MCP sandbox.`,
    };
  }

  return {
    decision: "prompt",
    reason: `Agent requested permission for "${title || kind || "unknown tool"}".`,
  };
}

export function pickPermissionOptionId(
  options: readonly AcpPermissionOption[],
  allow: boolean,
): string | null {
  if (options.length === 0) return null;
  if (allow) {
    return (
      options.find((o) => o.kind === "allow_once")?.optionId ??
      options.find((o) => o.kind?.startsWith("allow"))?.optionId ??
      options.find((o) => /allow/i.test(o.name ?? ""))?.optionId ??
      options[0]?.optionId ??
      null
    );
  }
  return (
    options.find((o) => o.kind === "reject_once")?.optionId ??
    options.find((o) => o.kind?.startsWith("reject") || o.kind?.startsWith("deny"))?.optionId ??
    options.find((o) => /reject|deny|cancel/i.test(o.name ?? ""))?.optionId ??
    options[options.length - 1]?.optionId ??
    null
  );
}
