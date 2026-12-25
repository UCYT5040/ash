import { AcpAvailableCommandSchema, type AcpAvailableCommand } from "@ash/shared";
import type { AcpPermissionOption, AcpToolCallInfo } from "./permissions";

export interface AcpMcpServerEnv {
  name: string;
  value: string;
}

export interface AcpMcpServerConfig {
  name: string;
  command: string;
  args: string[];
  env: AcpMcpServerEnv[];
}

export interface AcpConfigOption {
  id: string;
  name?: string;
  category?: string;
  type?: string;
  currentValue?: string;
  options?: Array<{ value: string; name?: string }>;
}

export interface AcpInitializeResult {
  protocolVersion?: number;
  agentInfo?: { name?: string; version?: string };
  agentCapabilities?: {
    loadSession?: boolean;
    sessionCapabilities?: {
      resume?: unknown;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
}

export interface AcpSessionResult {
  sessionId: string;
  configOptions?: AcpConfigOption[];
}

export interface AcpPromptResult {
  stopReason?: string;
  [key: string]: unknown;
}

export interface AcpPermissionOutcome {
  optionId: string | null;
  cancelled?: boolean;
}

export interface AcpClientCallbacks {
  onAssistantChunk?: (text: string) => void;
  onToolUpdate?: (summary: string) => void;
  onAvailableCommands?: (commands: AcpAvailableCommand[]) => void;
  onPermissionRequest?: (
    toolCall: AcpToolCallInfo,
    options: readonly AcpPermissionOption[],
  ) => Promise<AcpPermissionOutcome> | AcpPermissionOutcome;
}

interface PendingRpc {
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface JsonRpcMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

export class AcpRpcError extends Error {
  readonly code?: number;
  readonly data?: unknown;

  constructor(message: string, code?: number, data?: unknown) {
    super(message);
    this.name = "AcpRpcError";
    this.code = code;
    this.data = data;
  }
}

export class AcpStdioClient {
  private readonly proc: ReturnType<typeof Bun.spawn>;
  private readonly callbacks: AcpClientCallbacks;
  private readonly pending = new Map<number, PendingRpc>();
  private nextId = 1;
  private closed = false;
  private readLoopPromise: Promise<void>;
  private stderrText = "";
  private stderrPromise: Promise<void>;

  constructor(
    args: readonly string[],
    options: {
      cwd?: string;
      env?: Record<string, string | undefined>;
      callbacks?: AcpClientCallbacks;
    } = {},
  ) {
    this.callbacks = options.callbacks ?? {};
    this.proc = Bun.spawn([...args], {
      cwd: options.cwd,
      env: options.env ?? process.env,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    this.readLoopPromise = this.startReadLoop();
    this.stderrPromise = this.startStderrLoop();
  }

  get recentStderr(): string {
    return this.stderrText.slice(-2000).trim();
  }

  private async startStderrLoop(): Promise<void> {
    const stream = this.proc.stderr as ReadableStream<Uint8Array> | null;
    if (!stream) return;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        this.stderrText += decoder.decode(value, { stream: true });
        if (this.stderrText.length > 8192) {
          this.stderrText = this.stderrText.slice(-4096);
        }
      }
    } catch {
      // ignore on shutdown
    }
  }

  private async startReadLoop(): Promise<void> {
    const stream = this.proc.stdout as ReadableStream<Uint8Array> | null;
    if (!stream) return;
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        while (true) {
          const idx = buffer.indexOf("\n");
          if (idx === -1) break;
          const line = buffer.slice(0, idx).trim();
          buffer = buffer.slice(idx + 1);
          if (!line) continue;

          let msg: JsonRpcMessage;
          try {
            msg = JSON.parse(line) as JsonRpcMessage;
          } catch {
            continue;
          }
          await this.handleMessage(msg);
        }
      }
    } catch (err) {
      this.rejectAllPending(err instanceof Error ? err : new Error(String(err)));
    } finally {
      this.rejectAllPending(
        new Error(
          this.recentStderr
            ? `ACP process exited: ${this.recentStderr}`
            : "ACP process closed stdout.",
        ),
      );
    }
  }

  private rejectAllPending(err: Error): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }

  private write(msg: unknown): void {
    if (this.closed) {
      throw new Error("ACP client is closed.");
    }
    const stdin = this.proc.stdin as { write: (data: string | Uint8Array) => number | Promise<number> };
    stdin.write(JSON.stringify(msg) + "\n");
  }

  private async handleMessage(msg: JsonRpcMessage): Promise<void> {
    // Response to one of our outgoing requests.
    if (msg.id !== undefined && (msg.result !== undefined || msg.error !== undefined) && !msg.method) {
      const id = typeof msg.id === "number" ? msg.id : Number(msg.id);
      const entry = this.pending.get(id);
      if (!entry) return;
      this.pending.delete(id);
      clearTimeout(entry.timer);
      if (msg.error) {
        entry.reject(
          new AcpRpcError(
            msg.error.message ?? "ACP RPC error",
            msg.error.code,
            msg.error.data,
          ),
        );
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    // Notification from agent.
    if (msg.method && msg.id === undefined) {
      if (msg.method === "session/update") {
        this.handleSessionUpdate(msg.params ?? {});
      }
      return;
    }

    // Incoming request from agent (e.g. session/request_permission).
    if (msg.method && msg.id !== undefined) {
      if (msg.method === "session/request_permission") {
        const params = msg.params ?? {};
        const toolCall = (params.toolCall ?? {}) as AcpToolCallInfo;
        const options = Array.isArray(params.options)
          ? (params.options as AcpPermissionOption[])
          : [];
        try {
          const outcome = this.callbacks.onPermissionRequest
            ? await this.callbacks.onPermissionRequest(toolCall, options)
            : { optionId: null, cancelled: true };
          const responseOutcome = outcome.optionId
            ? { outcome: "selected", optionId: outcome.optionId }
            : { outcome: "cancelled" };
          this.write({
            jsonrpc: "2.0",
            id: msg.id,
            result: { outcome: responseOutcome },
          });
        } catch (err) {
          this.write({
            jsonrpc: "2.0",
            id: msg.id,
            error: {
              code: -32603,
              message: err instanceof Error ? err.message : String(err),
            },
          });
        }
        return;
      }

      // Unsupported client method.
      this.write({
        jsonrpc: "2.0",
        id: msg.id,
        error: {
          code: -32601,
          message: `Method not supported by ASH client: ${msg.method}`,
        },
      });
    }
  }

  private handleSessionUpdate(params: Record<string, unknown>): void {
    const update = (params.update as Record<string, unknown> | undefined) ?? params;
    const sessionUpdate = update.sessionUpdate;
    if (sessionUpdate === "agent_message_chunk") {
      const content = update.content as { type?: string; text?: string } | undefined;
      if (content?.type === "text" && typeof content.text === "string") {
        this.callbacks.onAssistantChunk?.(content.text);
      }
    } else if (sessionUpdate === "tool_call" || sessionUpdate === "tool_call_update") {
      const title = typeof update.title === "string" ? update.title : "tool";
      const status = typeof update.status === "string" ? update.status : "";
      this.callbacks.onToolUpdate?.(status ? `${title} [${status}]` : title);
    } else if (sessionUpdate === "available_commands_update") {
      const rawList = update.availableCommands;
      if (!Array.isArray(rawList)) return;
      const commands: AcpAvailableCommand[] = [];
      for (const item of rawList) {
        if (!item || typeof item !== "object") continue;
        const rec = item as Record<string, unknown>;
        const rawName = typeof rec.name === "string" ? rec.name.trim().replace(/^\/+/, "") : "";
        const description = typeof rec.description === "string" ? rec.description : "";
        const rawInput =
          rec.input && typeof rec.input === "object"
            ? (rec.input as Record<string, unknown>)
            : undefined;
        const hint = typeof rawInput?.hint === "string" ? rawInput.hint : undefined;
        const parsed = AcpAvailableCommandSchema.safeParse({
          name: rawName,
          description,
          ...(hint !== undefined ? { input: { hint } } : {}),
        });
        if (parsed.success) {
          commands.push(parsed.data);
        }
      }
      this.callbacks.onAvailableCommands?.(commands);
    }
  }

  request<T = unknown>(
    method: string,
    params: Record<string, unknown>,
    timeoutMs = 60_000,
  ): Promise<T> {
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`ACP request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      });

      try {
        this.write({ jsonrpc: "2.0", id, method, params });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async initialize(clientVersion = "0.1.0"): Promise<AcpInitializeResult> {
    return await this.request<AcpInitializeResult>(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "ash", version: clientVersion },
      },
      30_000,
    );
  }

  async newSession(
    cwd: string,
    mcpServers: readonly AcpMcpServerConfig[],
  ): Promise<AcpSessionResult> {
    return await this.request<AcpSessionResult>(
      "session/new",
      { cwd, mcpServers: [...mcpServers] },
      60_000,
    );
  }

  async loadSession(
    sessionId: string,
    cwd: string,
    mcpServers: readonly AcpMcpServerConfig[],
  ): Promise<AcpSessionResult> {
    return await this.request<AcpSessionResult>(
      "session/load",
      { sessionId, cwd, mcpServers: [...mcpServers] },
      60_000,
    );
  }

  async resumeSession(
    sessionId: string,
    cwd: string,
    mcpServers: readonly AcpMcpServerConfig[],
  ): Promise<AcpSessionResult> {
    return await this.request<AcpSessionResult>(
      "session/resume",
      { sessionId, cwd, mcpServers: [...mcpServers] },
      60_000,
    );
  }

  async setModel(
    sessionId: string,
    model: string,
    configOptions?: readonly AcpConfigOption[],
  ): Promise<boolean> {
    const modelOpt = configOptions?.find((o) => o.id === "model" || o.category === "model");
    if (modelOpt) {
      if (modelOpt.currentValue === model) return true;
      try {
        await this.request(
          "session/set_config_option",
          { sessionId, configId: modelOpt.id, value: model },
          30_000,
        );
        return true;
      } catch (err) {
        if (!(err instanceof AcpRpcError) || err.code !== -32601) {
          throw err;
        }
      }
    }

    // Fallback for agents implementing session/set_model directly.
    try {
      await this.request("session/set_model", { sessionId, modelId: model }, 30_000);
      return true;
    } catch (err) {
      if (err instanceof AcpRpcError && err.code === -32601) {
        return false;
      }
      throw err;
    }
  }

  async prompt(
    sessionId: string,
    text: string,
    timeoutMs = 300_000,
  ): Promise<AcpPromptResult> {
    return await this.request<AcpPromptResult>(
      "session/prompt",
      {
        sessionId,
        prompt: [{ type: "text", text }],
      },
      timeoutMs,
    );
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.rejectAllPending(new Error("ACP client closed."));
    try {
      this.proc.kill();
    } catch {
      // ignore
    }
    await Promise.allSettled([this.proc.exited, this.readLoopPromise, this.stderrPromise]);
  }
}
