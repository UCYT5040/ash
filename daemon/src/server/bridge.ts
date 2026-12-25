import { SseEventSchema, type SseEvent } from "@ash/shared";
import { loadCoordinatorToken, type CredentialOptions } from "../config/credentials";
import {
  readConfig,
  resolveCoordinatorConfig,
  resolveDaemonConfig,
} from "../config/store";
import { CoordinatorClient } from "../coordinator/client";

export interface CoordinatorBridgeStatus {
  configured: boolean;
  connected: boolean;
  sseConnected: boolean;
  url: string | null;
  daemonId: string | null;
  reviewerId: string | null;
  lastHeartbeatAt: string | null;
  lastError: string | null;
}

export interface CoordinatorBridgeOptions {
  configPath: string;
  version: string;
  credentialOptions?: CredentialOptions;
  onStatusChange?: (status: CoordinatorBridgeStatus) => void;
  onEvent?: (event: SseEvent) => void;
  fetchImpl?: typeof fetch;
}

const DEFAULT_HEARTBEAT_MS = 30_000;
const INITIAL_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

export class CoordinatorBridge {
  private readonly configPath: string;
  private readonly version: string;
  private readonly credentialOptions?: CredentialOptions;
  private readonly onStatusChange?: (status: CoordinatorBridgeStatus) => void;
  private readonly onEvent?: (event: SseEvent) => void;
  private readonly fetchImpl: typeof fetch;

  private client: CoordinatorClient | null = null;
  private activeToken: string | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private sseAbort: AbortController | null = null;
  private running = false;
  private backoffMs = INITIAL_BACKOFF_MS;
  private leaseTtlMs = 120_000;
  private heartbeatIntervalMs = DEFAULT_HEARTBEAT_MS;

  private status: CoordinatorBridgeStatus = {
    configured: false,
    connected: false,
    sseConnected: false,
    url: null,
    daemonId: null,
    reviewerId: null,
    lastHeartbeatAt: null,
    lastError: null,
  };

  constructor(options: CoordinatorBridgeOptions) {
    this.configPath = options.configPath;
    this.version = options.version;
    this.credentialOptions = options.credentialOptions;
    this.onStatusChange = options.onStatusChange;
    this.onEvent = options.onEvent;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  getClient(): {
    client: CoordinatorClient;
    daemonId: string;
    reviewerId: string;
    leaseTtlMs: number;
    heartbeatIntervalMs: number;
  } | null {
    if (!this.client || !this.status.daemonId || !this.status.reviewerId) {
      return null;
    }
    return {
      client: this.client,
      daemonId: this.status.daemonId,
      reviewerId: this.status.reviewerId,
      leaseTtlMs: this.leaseTtlMs,
      heartbeatIntervalMs: this.heartbeatIntervalMs,
    };
  }

  getStatus(): CoordinatorBridgeStatus {
    return { ...this.status };
  }

  private setStatus(patch: Partial<CoordinatorBridgeStatus>): void {
    this.status = { ...this.status, ...patch };
    this.onStatusChange?.(this.getStatus());
  }

  private clearTimersAndStreams(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.sseAbort) {
      this.sseAbort.abort();
      this.sseAbort = null;
    }
  }

  async start(): Promise<void> {
    this.running = true;
    await this.reload();
  }

  async reload(): Promise<void> {
    this.clearTimersAndStreams();
    this.client = null;
    this.activeToken = null;
    this.backoffMs = INITIAL_BACKOFF_MS;

    const config = await readConfig(this.configPath);
    const resolved = resolveCoordinatorConfig(config);
    if (!resolved) {
      this.setStatus({
        configured: false,
        connected: false,
        sseConnected: false,
        url: null,
        daemonId: null,
        reviewerId: null,
        lastError: null,
      });
      return;
    }

    const tokenCred = await loadCoordinatorToken(this.credentialOptions);
    if (!tokenCred) {
      this.setStatus({
        configured: false,
        connected: false,
        sseConnected: false,
        url: resolved.url,
        daemonId: resolved.daemonId,
        reviewerId: resolved.reviewerId,
        lastError: "Coordinator token is not set.",
      });
      return;
    }

    this.activeToken = tokenCred.value;
    this.client = new CoordinatorClient({
      baseUrl: resolved.url,
      token: tokenCred.value,
      fetchImpl: this.fetchImpl,
    });

    this.setStatus({
      configured: true,
      connected: false,
      sseConnected: false,
      url: resolved.url,
      daemonId: resolved.daemonId,
      reviewerId: resolved.reviewerId,
      lastError: null,
    });

    if (!this.running) return;

    await this.sendRegisterHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      void this.sendRegisterHeartbeat();
    }, this.heartbeatIntervalMs);
    this.openSseStream();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.clearTimersAndStreams();
    this.client = null;
    this.activeToken = null;
    this.setStatus({ connected: false, sseConnected: false });
  }

  private async sendRegisterHeartbeat(): Promise<void> {
    if (!this.client || !this.running) return;
    try {
      const config = await readConfig(this.configPath);
      const resolved = resolveCoordinatorConfig(config);
      if (!resolved) return;
      const daemonCfg = resolveDaemonConfig(config);
      const reg = await this.client.register({
        daemonId: resolved.daemonId,
        reviewerId: resolved.reviewerId,
        version: this.version,
        platform: process.platform,
        sandboxMode: config.runner?.backend === "host" ? "host" : "container",
        programs:
          daemonCfg.enrolledPrograms.length > 0
            ? daemonCfg.enrolledPrograms
            : config.defaultProgram
              ? [config.defaultProgram]
              : [],
      });
      this.leaseTtlMs = reg.leaseTtlMs;
      if (reg.heartbeatIntervalMs !== this.heartbeatIntervalMs) {
        this.heartbeatIntervalMs = reg.heartbeatIntervalMs;
        if (this.heartbeatTimer && this.running) {
          clearInterval(this.heartbeatTimer);
          this.heartbeatTimer = setInterval(() => {
            void this.sendRegisterHeartbeat();
          }, this.heartbeatIntervalMs);
        }
      }
      this.setStatus({
        connected: true,
        lastHeartbeatAt: reg.serverTime,
        lastError: null,
      });
    } catch (err) {
      this.setStatus({
        connected: false,
        lastError: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private scheduleReconnect(): void {
    if (!this.running || !this.status.configured || this.reconnectTimer) return;
    const delay = this.backoffMs;
    this.backoffMs = Math.min(this.backoffMs * 2, MAX_BACKOFF_MS);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.running && this.status.configured) {
        this.openSseStream();
      }
    }, delay);
  }

  private openSseStream(): void {
    if (!this.running || !this.status.url || !this.activeToken) return;
    const abort = new AbortController();
    this.sseAbort = abort;
    const url = `${this.status.url}/api/v1/events`;
    const token = this.activeToken;

    void (async () => {
      try {
        const res = await this.fetchImpl(url, {
          headers: { authorization: `Bearer ${token}` },
          signal: abort.signal,
        });
        if (!res.ok || !res.body) {
          throw new Error(`SSE stream returned HTTP ${res.status}`);
        }
        this.backoffMs = INITIAL_BACKOFF_MS;
        this.setStatus({ sseConnected: true, lastError: null });

        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (!abort.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });

          while (true) {
            const sep = buffer.indexOf("\n\n");
            if (sep === -1) break;
            const frame = buffer.slice(0, sep);
            buffer = buffer.slice(sep + 2);
            this.handleSseFrame(frame);
          }
        }
      } catch (err) {
        if (!abort.signal.aborted) {
          this.setStatus({
            sseConnected: false,
            lastError: err instanceof Error ? err.message : String(err),
          });
        }
      } finally {
        if (this.sseAbort === abort) {
          this.sseAbort = null;
          this.setStatus({ sseConnected: false });
          this.scheduleReconnect();
        }
      }
    })();
  }

  private handleSseFrame(frame: string): void {
    let eventName = "";
    const dataLines: string[] = [];
    for (const rawLine of frame.split(/\r?\n/)) {
      if (rawLine.startsWith("event:")) {
        eventName = rawLine.slice(6).trim();
      } else if (rawLine.startsWith("data:")) {
        dataLines.push(rawLine.slice(5).trim());
      }
    }
    if (!eventName || dataLines.length === 0) return;

    try {
      const parsedData = JSON.parse(dataLines.join("\n")) as unknown;
      const validated = SseEventSchema.safeParse({
        event: eventName,
        data: parsedData,
      });
      if (validated.success) {
        this.onEvent?.(validated.data);
      }
    } catch {
      // Ignore malformed SSE payloads.
    }
  }
}
