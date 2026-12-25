import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import os from "node:os";
import { DaemonPairingPayloadSchema, type DaemonPairingPayload } from "@ash/shared";
import {
  saveCoordinatorToken,
  saveDaemonToken,
  type CredentialOptions,
} from "../config/credentials";
import { normalizeBaseUrl, readConfig, writeConfig } from "../config/store";

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

export function generateDaemonId(): string {
  const host = os.hostname().toLowerCase().replace(/[^a-z0-9-]+/g, "-").slice(0, 24) || "host";
  return `daemon-${host}-${randomBytes(3).toString("hex")}`;
}

export function encodePairingPayload(payload: DaemonPairingPayload): string {
  const validated = DaemonPairingPayloadSchema.parse(payload);
  return Buffer.from(JSON.stringify(validated), "utf8").toString("base64url");
}

export function decodePairingPayload(raw: string): DaemonPairingPayload {
  let decoded: unknown;
  try {
    const json = Buffer.from(raw.trim(), "base64url").toString("utf8");
    decoded = JSON.parse(json);
  } catch (err) {
    throw new Error(
      `Invalid pairing payload (expected base64url JSON): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return DaemonPairingPayloadSchema.parse(decoded);
}

export interface ApplyPairingOptions {
  configPath: string;
  credentialOptions?: CredentialOptions;
}

export interface ApplyPairingResult {
  daemonId: string;
  allowedOrigins: string[];
  coordinatorConfigured: boolean;
  warnings: string[];
}

export async function applyPairingPayload(
  payload: DaemonPairingPayload,
  options: ApplyPairingOptions,
): Promise<ApplyPairingResult> {
  const validated = DaemonPairingPayloadSchema.parse(payload);
  const warnings: string[] = [];

  const savedDaemon = await saveDaemonToken(validated.daemonToken, options.credentialOptions);
  if (savedDaemon.warning) warnings.push(savedDaemon.warning);

  if (validated.coordinatorToken) {
    const savedCoord = await saveCoordinatorToken(
      validated.coordinatorToken,
      options.credentialOptions,
    );
    if (savedCoord.warning) warnings.push(savedCoord.warning);
  }

  const config = await readConfig(options.configPath);
  const next = { ...config };

  if (validated.webOrigin) {
    const normalizedOrigin = new URL(validated.webOrigin).origin;
    const mergedOrigins = [
      ...new Set([...(config.daemon?.allowedOrigins ?? []), normalizedOrigin]),
    ];
    next.daemon = {
      ...config.daemon,
      allowedOrigins: mergedOrigins,
    };
  }

  const daemonId = config.coordinator?.daemonId?.trim() || generateDaemonId();
  if (validated.coordinatorUrl || validated.reviewerId || config.coordinator) {
    next.coordinator = {
      ...config.coordinator,
      daemonId,
      ...(validated.coordinatorUrl
        ? { url: normalizeBaseUrl(validated.coordinatorUrl) }
        : {}),
      ...(validated.reviewerId ? { reviewerId: validated.reviewerId.trim() } : {}),
    };
  }

  await writeConfig(next, options.configPath);

  return {
    daemonId,
    allowedOrigins: next.daemon?.allowedOrigins ?? [],
    coordinatorConfigured: Boolean(next.coordinator?.url && next.coordinator?.reviewerId),
    warnings,
  };
}

export function extractBearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

export function verifyDaemonBearerToken(request: Request, expectedToken: string): boolean {
  const provided = extractBearerToken(request);
  if (!provided || !expectedToken) return false;
  return timingSafeEqual(sha256(provided), sha256(expectedToken));
}

function isLocalhostOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      (url.protocol === "http:" || url.protocol === "https:") &&
      (url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

export function isOriginAllowed(
  origin: string | null,
  allowedOrigins: readonly string[],
  allowLocalhost = true,
): boolean {
  if (!origin) return false;
  let normalized: string;
  try {
    normalized = new URL(origin).origin;
  } catch {
    return false;
  }
  if (allowLocalhost && isLocalhostOrigin(normalized)) {
    return true;
  }
  for (const allowed of allowedOrigins) {
    try {
      if (new URL(allowed).origin === normalized) return true;
    } catch {
      // ignore malformed entry
    }
  }
  return false;
}

export function resolveCorsHeaders(
  request: Request,
  allowedOrigins: readonly string[],
  allowLocalhost = true,
): Record<string, string> {
  const origin = request.headers.get("origin");
  if (!origin || !isOriginAllowed(origin, allowedOrigins, allowLocalhost)) {
    return {};
  }
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    "access-control-allow-headers": "Authorization, Content-Type",
    "access-control-allow-private-network": "true",
    vary: "Origin",
  };
}
