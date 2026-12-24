import { unflatten } from "devalue";
import { svelteKitDataEnvelopeSchema, type SvelteKitDataEnvelope } from "./schemas";

export class DevalueDecodeError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "DevalueDecodeError";
  }
}

export type DecodedNode =
  | { type: "data"; data: unknown; uses?: Record<string, unknown>; slash?: string }
  | { type: "skip"; data: null }
  | { type: "error"; error?: unknown; status?: number };

export type DecodedEnvelope =
  | { type: "data"; nodes: DecodedNode[] }
  | { type: "redirect"; status: number; location: string }
  | { type: "error"; error?: unknown; status?: number };

// SvelteKit encodes streamed promises with a `Promise` tag; represent unresolved ones as null.
const SVELTEKIT_REVIVERS: Record<string, (value: unknown) => unknown> = {
  Promise: () => null,
};

export function buildDataUrl(baseUrl: string, routePath: string): string {
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch (err) {
    throw new DevalueDecodeError(`Invalid base URL "${baseUrl}".`, { cause: err });
  }

  if (base.protocol !== "http:" && base.protocol !== "https:") {
    throw new DevalueDecodeError(`Unsupported protocol "${base.protocol}" in base URL "${baseUrl}".`);
  }

  const trimmed = routePath.trim();
  if (!trimmed) {
    throw new DevalueDecodeError("Route path cannot be empty.");
  }

  let target: URL;
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed)) {
    try {
      target = new URL(trimmed);
    } catch (err) {
      throw new DevalueDecodeError(`Invalid route URL "${routePath}".`, { cause: err });
    }
    if (target.origin !== base.origin) {
      throw new DevalueDecodeError(
        `Refusing cross-origin path "${routePath}" (expected origin ${base.origin}).`,
      );
    }
  } else {
    const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
    target = new URL(normalized, base);
    if (target.origin !== base.origin) {
      throw new DevalueDecodeError(
        `Refusing cross-origin path "${routePath}" (expected origin ${base.origin}).`,
      );
    }
  }

  const pathname = target.pathname;
  if (pathname.endsWith("/__data.json")) {
    return target.toString();
  }

  const stripped = pathname.replace(/\/+$/, "");
  target.pathname = stripped.length === 0 ? "/__data.json" : `${stripped}/__data.json`;
  return target.toString();
}

export function parseDataResponseText(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) {
    throw new DevalueDecodeError("Empty response body from __data.json endpoint.");
  }

  // SvelteKit streams trailing NDJSON chunk lines after the initial envelope when loads return promises.
  const firstLine = trimmed.split(/\r?\n/, 1)[0] ?? trimmed;
  try {
    return JSON.parse(firstLine);
  } catch (err) {
    throw new DevalueDecodeError(
      `Invalid JSON in __data.json response: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
}

export function decodeDevaluePayload(rawJson: unknown): DecodedEnvelope {
  const parsed = svelteKitDataEnvelopeSchema.safeParse(rawJson);
  if (!parsed.success) {
    const detail = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "root"}: ${issue.message}`)
      .join("; ");
    throw new DevalueDecodeError(`Unexpected SvelteKit __data.json envelope: ${detail}`);
  }

  const envelope: SvelteKitDataEnvelope = parsed.data;
  if (envelope.type === "redirect") {
    return {
      type: "redirect",
      status: envelope.status ?? 302,
      location: envelope.location,
    };
  }
  if (envelope.type === "error") {
    return envelope;
  }

  const nodes: DecodedNode[] = envelope.nodes.map((node, index) => {
    if (node === null || node.type === "skip") {
      return { type: "skip", data: null };
    }
    if (node.type === "error") {
      return { type: "error", error: node.error, status: node.status };
    }
    try {
      const revived = unflatten(node.data, SVELTEKIT_REVIVERS);
      return {
        type: "data",
        data: revived,
        uses: node.uses,
        slash: node.slash,
      };
    } catch (err) {
      throw new DevalueDecodeError(
        `Failed to unflatten node ${index}: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
  });

  return { type: "data", nodes };
}

export function mergeDataNodes(nodes: readonly DecodedNode[]): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const node of nodes) {
    if (node.type !== "data") {
      continue;
    }
    if (node.data && typeof node.data === "object" && !Array.isArray(node.data)) {
      Object.assign(merged, node.data);
    }
  }
  return merged;
}
