import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createAshMcpServer } from "../src/acp/mcp-server";
import { createSqliteAcpStore } from "../src/acp/store";
import { createSqliteAuditStore } from "../src/audit/sqlite-store";
import { openLocalRepo, runGit } from "../src/checks/repo";
import { createSqliteBrowserScriptStore } from "../src/runner/browser-scripts";
import { HostCommandRunner } from "../src/runner/host";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "ash-mcp-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

function parseToolText(result: unknown): unknown {
  const content = (result as { content: Array<{ type: string; text: string }> }).content;
  return JSON.parse(content[0]!.text);
}

describe("acp/mcp-server", () => {
  test("exposes all ASH tools and persists recipe, script, recommendation, and transcript entries", async () => {
    const repoDir = await makeTempDir();
    await runGit(["init", "-b", "main"], { cwd: repoDir });
    await runGit(["config", "user.name", "Tester"], { cwd: repoDir });
    await runGit(["config", "user.email", "test@example.com"], { cwd: repoDir });
    await writeFile(path.join(repoDir, "README.md"), "# Demo Repo\n", "utf8");
    await writeFile(path.join(repoDir, "main.py"), "print('hi')\n", "utf8");
    await runGit(["add", "."], { cwd: repoDir });
    await runGit(["commit", "-m", "init"], { cwd: repoDir });

    const repo = await openLocalRepo(repoDir);
    const auditStore = createSqliteAuditStore(":memory:");
    const acpStore = createSqliteAcpStore(":memory:");
    const browserScriptStore = createSqliteBrowserScriptStore(":memory:");

    auditStore.save({
      fingerprint: "fp_1",
      programSlug: "prog_1",
      projectId: "sub_1",
      commitSha: repo.commitSha,
      shipVersion: 1,
      ingestVersion: 1,
      snapshotVersion: 1,
      auditedAt: "2026-12-24T21:00:00.000Z",
      auditedBy: "tester@example.com",
      isPartial: false,
      syncedAt: null,
      bundle: {
        projectId: "sub_1",
        programSlug: "prog_1",
        commitSha: repo.commitSha,
        auditedAt: "2026-12-24T21:00:00.000Z",
        auditedBy: "tester@example.com",
        sandboxMode: "container",
        checks: [],
        demoRecipe: {
          kind: "live-url",
          source: "deterministic",
          confidence: "high",
          launchMode: "browser",
          url: "https://example.com",
        },
        artifacts: [],
      },
    });

    const server = createAshMcpServer({
      programSlug: "prog_1",
      projectId: "sub_1",
      sessionId: "sess_1",
      commitSha: repo.commitSha,
      project: null,
      repo,
      runner: new HostCommandRunner(),
      auditStore,
      acpStore,
      browserScriptStore,
    });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "ash-test-client", version: "0.0.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const listed = await client.listTools();
      const names = listed.tools.map((t) => t.name).sort();
      expect(names).toEqual([
        "get_submission_context",
        "list_repo_files",
        "read_repo_file",
        "record_acp_check",
        "report_static_check_gap",
        "run_command",
        "save_browser_script",
        "set_demo_recipe",
        "submit_recommendation",
      ]);

      const ctxRes = parseToolText(
        await client.callTool({ name: "get_submission_context", arguments: {} }),
      ) as { demoRecipeGuidance: string; acpChecks: Array<{ id: string }> };
      expect(ctxRes.demoRecipeGuidance).toContain("Do NOT spend extra steps");
      expect(ctxRes.acpChecks.some((c) => c.id === "ai-slop")).toBe(true);

      const filesRes = parseToolText(
        await client.callTool({ name: "list_repo_files", arguments: {} }),
      ) as { files: string[] };
      expect(filesRes.files).toEqual(["README.md", "main.py"]);

      const readRes = parseToolText(
        await client.callTool({ name: "read_repo_file", arguments: { path: "README.md" } }),
      ) as { content: string };
      expect(readRes.content).toBe("# Demo Repo\n");

      const cmdRes = parseToolText(
        await client.callTool({ name: "run_command", arguments: { command: "echo sandbox-ok" } }),
      ) as { exitCode: number; stdout: string };
      expect(cmdRes.exitCode).toBe(0);
      expect(cmdRes.stdout.trim()).toBe("sandbox-ok");

      await client.callTool({
        name: "set_demo_recipe",
        arguments: {
          kind: "local",
          launchMode: "terminal",
          startCmd: "python3 main.py",
        },
      });
      expect(acpStore.getDemoRecipe("prog_1", "sub_1")?.source).toBe("acp");

      await client.callTool({
        name: "save_browser_script",
        arguments: {
          name: "skip-wait",
          description: "Skips 1m timer",
          code: "window.__SKIP = true;",
        },
      });
      expect(browserScriptStore.list("prog_1", "sub_1")).toHaveLength(1);

      await client.callTool({
        name: "record_acp_check",
        arguments: {
          checkId: "paid-work",
          status: "pass",
          summary: "Personal hobby project.",
        },
      });
      expect(acpStore.getAcpCheckResults("sess_1")[0]?.checkId).toBe("paid-work");

      const recRes = parseToolText(
        await client.callTool({
          name: "submit_recommendation",
          arguments: {
            decision: "approved",
            summary: "App works cleanly",
            draftNote: "Great work!",
            demoExpectation: "works",
            flagDispositions: [],
          },
        }),
      ) as { ok: boolean; recommendationId: string; missingAcpChecks?: string[] };
      expect(recRes.ok).toBe(true);
      expect(recRes.missingAcpChecks).toContain("ai-slop");
      expect(recRes.missingAcpChecks).not.toContain("paid-work");
      expect(acpStore.getLatestRecommendation("prog_1", "sub_1")?.recommendationId).toBe(
        recRes.recommendationId,
      );

      const transcript = acpStore.getTranscript("sess_1");
      expect(transcript.some((e) => e.kind === "decision")).toBe(true);
    } finally {
      await Promise.all([client.close(), server.close()]);
      auditStore.close();
      acpStore.close();
      browserScriptStore.close();
    }
  });
});
