import { describe, expect, test } from "bun:test";
import { defaultRejectMessagesConfig, type AriProject, type AuditBundle } from "@ash/shared";
import { AcpStdioClient } from "../src/acp/client";
import {
  buildDeterministicRejection,
  getFailedBlockingChecks,
} from "../src/acp/deterministic";
import { createSqliteAcpStore } from "../src/acp/store";
import {
  evaluatePermissionRequest,
  isSandboxedShellCommand,
  pickPermissionOptionId,
} from "../src/acp/permissions";
import {
  buildDeterministicRejectionReviewPrompt,
  buildMissingChecksFollowUpPrompt,
  buildTriagePrompt,
  formatTranscriptHandoff,
} from "../src/acp/triage";

function makeFakeProject(): AriProject {
  return {
    ship: {
      id: "sub_1",
      projectId: "proj_1",
      title: "Sample App",
      description: "Test description",
      author: "Ada",
      authorSlackId: null,
      status: "pending",
      ingestVersion: 1,
      version: 1,
      track: "software",
      repoUrl: "https://github.com/example/sample",
      extraRepoUrls: [],
      demoUrl: "https://sample.vercel.app",
      thumbnailUrl: null,
      meta: null,
      color: "#338eda",
      receivedAt: "2026-12-24T00:00:00.000Z",
      ago: "1h",
      priority: false,
    },
    collaborators: null,
    makers: [],
    authors: [],
    hackatimeProjects: [],
    fileHours: null,
    pastProjects: [],
    evidence: { commits: [], clips: [], devlogs: [] },
    hours: {
      hackatimeSeconds: 7200,
      devlogSeconds: 0,
      lapseSeconds: 0,
      afterLastCommitSeconds: 0,
      programSeconds: 0,
      aiDiscountedSeconds: 0,
    },
    settlementEvidence: {
      commits: [],
      devlogs: [],
      clips: [],
      ship: { hackatimeSeconds: 7200, afterLastCommitSeconds: 0, programSeconds: 0 },
      collaborators: [],
    },
    deductionLabel: null,
    automaticCutNotes: [],
    rules: { hoursJustification: false, allowDeflation: false },
    update: null,
    warnings: [],
    liveChecks: null,
    snapshot: { version: 1, synced: true, syncedAgo: "1m", issue: null },
    checklist: [],
    fixes: [],
    snippets: [],
    customFields: [],
    pastReviews: [],
    draft: null,
    recorded: null,
    lock: { claimable: true, mine: false, readOnly: false, byName: null },
    viewer: {
      canReview: true,
      canSecondPass: false,
      canOverride: false,
      canUseVms: false,
      canViewReviewed: true,
      operatesProgram: false,
      isPoc: false,
    },
    state: {
      decided: false,
      closed: false,
      secondPass: false,
      heldByViewer: false,
      canEditHeld: false,
      canRevert: false,
      canManageVm: false,
      canLaunchVm: false,
      holds: {},
    },
    reviewGoal: { weekCount: 0, goal: 10 },
    nav: { index: 0, total: 1, inQueue: true, previousId: null, nextId: null, track: "software" },
    vmEnabled: false,
    vm: null,
    privatePanels: {},
  };
}

describe("acp/permissions", () => {
  test("detects sandboxed podman, docker, and bottles commands and blocks chained escapes", () => {
    expect(isSandboxedShellCommand("podman run --rm node:22 node -v")).toBe(true);
    expect(isSandboxedShellCommand("docker exec my_box ls -la")).toBe(true);
    expect(isSandboxedShellCommand("bottles-cli run -b Review -e app.exe")).toBe(true);
    expect(
      isSandboxedShellCommand(
        "flatpak run --command=bottles-cli com.usebottles.bottles run -b Review -e app.exe",
      ),
    ).toBe(true);

    // Must not auto-allow plain host commands or chained commands hiding host execution.
    expect(isSandboxedShellCommand("rm -rf /tmp/foo")).toBe(false);
    expect(isSandboxedShellCommand("podman run --rm alpine echo hi && curl evil.com")).toBe(false);
    expect(isSandboxedShellCommand("docker run --rm alpine echo $(whoami)")).toBe(false);
  });

  test("evaluates MCP tools, built-in sandboxed commands, and unsandboxed prompts", () => {
    expect(
      evaluatePermissionRequest(
        { title: "mcp__ash__record_acp_check", kind: "other" },
        { mcpRunnerBackend: "podman" },
      ).decision,
    ).toBe("allow");

    expect(
      evaluatePermissionRequest(
        { title: "mcp__ash__run_command", kind: "execute" },
        { mcpRunnerBackend: "podman" },
      ).decision,
    ).toBe("allow");

    expect(
      evaluatePermissionRequest(
        { title: "mcp__ash__run_command", kind: "execute" },
        { mcpRunnerBackend: "host" },
      ).decision,
    ).toBe("prompt");

    expect(
      evaluatePermissionRequest(
        { title: "shell", kind: "execute", rawInput: { command: "podman run --rm alpine true" } },
        { mcpRunnerBackend: "podman" },
      ).decision,
    ).toBe("allow");

    expect(
      evaluatePermissionRequest(
        { title: "shell", kind: "execute", rawInput: { command: "npm install" } },
        { mcpRunnerBackend: "podman" },
      ).decision,
    ).toBe("prompt");

    expect(
      evaluatePermissionRequest(
        { title: "Read README.md", kind: "read" },
        { mcpRunnerBackend: "podman" },
      ).decision,
    ).toBe("allow");

    expect(
      evaluatePermissionRequest(
        { title: "Edit main.ts", kind: "edit" },
        { mcpRunnerBackend: "podman" },
      ).decision,
    ).toBe("prompt");

    const options = [
      { optionId: "allow_1", kind: "allow_once", name: "Allow once" },
      { optionId: "deny_1", kind: "reject_once", name: "Reject" },
    ];
    expect(pickPermissionOptionId(options, true)).toBe("allow_1");
    expect(pickPermissionOptionId(options, false)).toBe("deny_1");
  });
});

describe("acp/triage prompts", () => {
  test("includes static checks, demo recipe guidance, ACP checks, and transcript handoff", () => {
    const audit: AuditBundle = {
      projectId: "sub_1",
      programSlug: "prog_1",
      commitSha: "abc1234",
      auditedAt: "2026-12-24T22:00:00.000Z",
      auditedBy: "tester",
      sandboxMode: "container",
      checks: [
        {
          checkId: "ari-flags",
          title: "Ari flags",
          status: "warn",
          severity: "warning",
          tier: "static",
          summary: "DOUBLE_DIP detected",
          durationMs: 2,
        },
      ],
      demoRecipe: {
        kind: "live-url",
        source: "deterministic",
        confidence: "high",
        launchMode: "browser",
        url: "https://sample.vercel.app",
      },
      artifacts: [],
    };

    const prompt = buildTriagePrompt({
      programSlug: "prog_1",
      project: makeFakeProject(),
      audit,
      demoRecipe: audit.demoRecipe,
      runnerBackend: "podman",
      handoffTranscript: [
        {
          seq: 0,
          at: "2026-12-24T21:00:00.000Z",
          sessionId: "old_sess",
          kind: "assistant",
          content: "Previous reviewer checked the build.",
        },
      ],
    });
    expect(prompt).toContain("DOUBLE_DIP detected");
    expect(prompt).toContain("Do NOT spend extra steps");
    expect(prompt).toContain("ai-slop");
    expect(prompt).toContain("Previous reviewer checked the build.");

    expect(formatTranscriptHandoff([])).toBe("");

    const followUpAlreadySubmitted = buildMissingChecksFollowUpPrompt(["ai-slop"], false);
    expect(followUpAlreadySubmitted).toContain("ai-slop");
    expect(followUpAlreadySubmitted).toContain("do NOT call `submit_recommendation` again");

    const followUpNeedsRec = buildMissingChecksFollowUpPrompt([], true);
    expect(followUpNeedsRec).toContain("submit_recommendation");
  });
});

describe("acp/client", () => {
  test("handles initialize, newSession, set_config_option, permission request, and streamed chunks", async () => {
    const fakeAgentScript = `
      const decoder = new TextDecoder();
      let buf = "";
      function send(msg) { process.stdout.write(JSON.stringify(msg) + "\\n"); }
      let selectedModel = "default-model";
      for await (const chunk of Bun.stdin.stream()) {
        buf += decoder.decode(chunk, { stream: true });
        while (true) {
          const idx = buf.indexOf("\\n");
          if (idx === -1) break;
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          if (msg.method === "initialize") {
            send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
          } else if (msg.method === "session/new") {
            send({
              jsonrpc: "2.0",
              id: msg.id,
              result: {
                sessionId: "fake_ses_1",
                configOptions: [{ id: "model", category: "model", type: "select", currentValue: selectedModel }],
              },
            });
          } else if (msg.method === "session/set_config_option") {
            selectedModel = msg.params.value;
            send({
              jsonrpc: "2.0",
              id: msg.id,
              result: { configOptions: [{ id: "model", currentValue: selectedModel }] },
            });
          } else if (msg.method === "session/prompt") {
            send({
              jsonrpc: "2.0",
              id: 99,
              method: "session/request_permission",
              params: {
                toolCall: { title: "shell", kind: "execute", rawInput: { command: "ls" } },
                options: [{ optionId: "allow", kind: "allow_once" }, { optionId: "deny", kind: "reject_once" }],
              },
            });
            pendingPromptId = msg.id;
          } else if (msg.id === 99) {
            send({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                update: {
                  sessionUpdate: "agent_message_chunk",
                  content: { type: "text", text: "perm=" + msg.result.outcome.optionId + " model=" + selectedModel },
                },
              },
            });
            send({ jsonrpc: "2.0", id: pendingPromptId, result: { stopReason: "end_turn" } });
          }
        }
      }
    `;

    let seenText = "";
    let seenPermission = false;
    const client = new AcpStdioClient([process.execPath, "-e", "let pendingPromptId;\n" + fakeAgentScript], {
      callbacks: {
        onAssistantChunk(text) {
          seenText += text;
        },
        onPermissionRequest(_toolCall, options) {
          seenPermission = true;
          return { optionId: pickPermissionOptionId(options, false) };
        },
      },
    });

    try {
      const init = await client.initialize();
      expect(init.protocolVersion).toBe(1);

      const session = await client.newSession(process.cwd(), []);
      expect(session.sessionId).toBe("fake_ses_1");

      const modelSet = await client.setModel(session.sessionId, "test/model-x", session.configOptions);
      expect(modelSet).toBe(true);

      const res = await client.prompt(session.sessionId, "hello");
      expect(res.stopReason).toBe("end_turn");
      expect(seenPermission).toBe(true);
      expect(seenText).toBe("perm=deny model=test/model-x");
    } finally {
      await client.close();
    }
  });

  test("parses available_commands_update notifications and persists commands in SQLite", async () => {
    const fakeAgentScript = `
      let buf = "";
      function send(obj) { process.stdout.write(JSON.stringify(obj) + "\\n"); }
      process.stdin.on("data", (chunk) => {
        buf += chunk.toString();
        let idx;
        while ((idx = buf.indexOf("\\n")) !== -1) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          const msg = JSON.parse(line);
          if (msg.method === "initialize") {
            send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
          } else if (msg.method === "session/new") {
            send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "cmd_ses_1" } });
            send({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "cmd_ses_1",
                update: {
                  sessionUpdate: "available_commands_update",
                  availableCommands: [
                    { name: "/compact", description: "Compact session history" },
                    { name: "plan", description: "Draft a plan", input: { hint: "goal" } },
                    { name: "", description: "Ignored invalid entry" },
                  ],
                },
              },
            });
          } else if (msg.method === "session/prompt") {
            send({
              jsonrpc: "2.0",
              method: "session/update",
              params: {
                sessionId: "cmd_ses_1",
                update: {
                  sessionUpdate: "available_commands_update",
                  availableCommands: [],
                },
              },
            });
            send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
          }
        }
      });
    `;

    const updates: Array<Array<{ name: string; description: string; input?: { hint?: string } }>> =
      [];
    const client = new AcpStdioClient([process.execPath, "-e", fakeAgentScript], {
      callbacks: {
        onAvailableCommands(cmds) {
          updates.push(cmds);
        },
      },
    });

    const store = createSqliteAcpStore(":memory:");
    try {
      await client.initialize();
      const session = await client.newSession(process.cwd(), []);
      await Bun.sleep(50);

      expect(updates.length).toBeGreaterThanOrEqual(1);
      expect(updates[0]).toEqual([
        { name: "compact", description: "Compact session history" },
        { name: "plan", description: "Draft a plan", input: { hint: "goal" } },
      ]);

      store.saveAvailableCommands("demo-prog", "sub_1", updates[0]!);
      expect(store.getAvailableCommands("demo-prog", "sub_1")).toEqual(updates[0]!);
      expect(store.getAvailableCommands("demo-prog", "missing")).toEqual([]);

      await client.prompt(session.sessionId, "/compact");
      expect(updates.at(-1)).toEqual([]);

      store.saveAvailableCommands("demo-prog", "sub_1", []);
      expect(store.getAvailableCommands("demo-prog", "sub_1")).toEqual([]);
    } finally {
      store.close();
      await client.close();
    }
  });
});

describe("acp/deterministic", () => {
  test("selects only failed blocker checks and builds a deterministic rejection recommendation", () => {
    const audit: AuditBundle = {
      projectId: "sub_1",
      programSlug: "prog_1",
      commitSha: "abc1234",
      auditedAt: "2026-12-24T00:00:00.000Z",
      auditedBy: "ash",
      sandboxMode: "container",
      checks: [
        {
          checkId: "readme-exists",
          title: "README present",
          status: "fail",
          severity: "blocker",
          tier: "static",
          summary: "No README found.",
          durationMs: 5,
        },
        {
          checkId: "readme-length",
          title: "README length",
          status: "fail",
          severity: "warning",
          tier: "static",
          summary: "Short README.",
          durationMs: 5,
        },
        {
          checkId: "demo-host",
          title: "Demo host accepted",
          status: "warn",
          severity: "blocker",
          tier: "static",
          summary: "Warning only.",
          durationMs: 5,
        },
        {
          checkId: "screenshot-shows-program",
          title: "Screenshot shows program working",
          status: "error",
          severity: "blocker",
          tier: "static",
          summary: "Decisions API error.",
          durationMs: 5,
        },
        {
          checkId: "repo-fork",
          title: "Repository is not a fork",
          status: "fail",
          severity: "info",
          tier: "static",
          summary: "Fork.",
          durationMs: 5,
        },
      ],
      demoRecipe: null,
      artifacts: [],
    };

    const failedBlocking = getFailedBlockingChecks(audit);
    expect(failedBlocking.map((c) => c.checkId)).toEqual(["readme-exists"]);

    const rec = buildDeterministicRejection({
      programSlug: "prog_1",
      projectId: "sub_1",
      commitSha: "abc1234",
      failedBlockingChecks: failedBlocking,
      rejectMessages: defaultRejectMessagesConfig(),
    });
    expect(rec.source).toBe("deterministic");
    expect(rec.decision).toBe("rejected");
    expect(rec.sessionId).toBe("deterministic");
    expect(rec.draftNote).toBe("Hi,\n- Please add a README!\nFix and reship!");
    expect(rec.flagDispositions).toEqual([
      { checkId: "readme-exists", action: "uphold", reason: "No README found." },
    ]);

    const reviewPrompt = buildDeterministicRejectionReviewPrompt({
      programSlug: "prog_1",
      project: makeFakeProject(),
      audit,
      failedBlockingChecks: failedBlocking,
      deterministicRejection: rec,
      runnerBackend: "podman",
    });
    expect(reviewPrompt).toContain("README present (readme-exists): No README found.");
    expect(reviewPrompt).toContain(rec.draftNote);
    expect(reviewPrompt).toContain("do not do anything");
  });
});
