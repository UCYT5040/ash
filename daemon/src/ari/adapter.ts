import {
  ariDecisionDraftSchema,
  type AriDecisionDraft,
  type AriProgramQueue,
  type AriProgramReviewed,
  type AriPrograms,
  type AriProject,
  type AriProjectMakers,
  type AriProjectReadme,
  type AriProjectTimeline,
  type AriTrack,
} from "@ash/shared";
import type { z } from "zod";
import {
  buildDataUrl,
  decodeDevaluePayload,
  DevalueDecodeError,
  mergeDataNodes,
  parseDataResponseText,
  type DecodedNode,
} from "./devalue";
import {
  mapAriProgramQueue,
  mapAriProgramReviewed,
  mapAriPrograms,
  mapAriProject,
  mapAriProjectMakers,
  mapAriProjectReadme,
  mapAriProjectTimeline,
  rawAriProgramQueueSchema,
  rawAriProgramReviewedSchema,
  rawAriProgramsSchema,
  rawAriProjectMakersSchema,
  rawAriProjectReadmeSchema,
  rawAriProjectSchema,
  rawAriProjectTimelineSchema,
  rawAriUserEnvelopeSchema,
} from "./schemas";

const AUTH_REDIRECT_PATTERN = /\/(login|signin|sign-in|auth|oauth)(\/|$|\?)/i;

export class AriError extends Error {
  readonly code: string;
  readonly exitCode: number;

  constructor(message: string, code = "ARI_ERROR", exitCode = 1, options?: ErrorOptions) {
    super(message, options);
    this.name = "AriError";
    this.code = code;
    this.exitCode = exitCode;
  }
}

export class AriAuthError extends AriError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, "ARI_AUTH_ERROR", 3, options);
    this.name = "AriAuthError";
  }
}

export class AriRedirectError extends AriError {
  readonly location: string;
  readonly status: number;

  constructor(location: string, status: number) {
    super(`Unexpected redirect (${status}) to ${location}`, "ARI_REDIRECT", 1);
    this.name = "AriRedirectError";
    this.location = location;
    this.status = status;
  }
}

export class AriHttpError extends AriError {
  readonly status: number;
  readonly url: string;

  constructor(status: number, url: string, message?: string) {
    super(message ?? `Ari returned HTTP ${status} for ${url}`, "ARI_HTTP_ERROR", 1);
    this.name = "AriHttpError";
    this.status = status;
    this.url = url;
  }
}

export class AriParseError extends AriError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, "ARI_PARSE_ERROR", 1, options);
    this.name = "AriParseError";
  }
}

export interface ProjectTarget {
  program: string;
  id: string;
}

export function parseProjectTarget(
  input: string,
  defaultProgram?: string,
  baseUrl?: string,
): ProjectTarget {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new AriError("Project ID cannot be empty.", "INVALID_TARGET", 2);
  }

  // Full URL: https://ari.hackclub.com/p/<program>/review/<id>
  if (/^https?:\/\//i.test(trimmed)) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch (err) {
      throw new AriError(`Invalid project URL "${input}".`, "INVALID_TARGET", 2, { cause: err });
    }
    if (baseUrl) {
      const expectedOrigin = new URL(baseUrl).origin;
      if (parsed.origin !== expectedOrigin) {
        throw new AriError(
          `Project URL origin (${parsed.origin}) does not match configured Ari base URL (${expectedOrigin}).`,
          "INVALID_TARGET",
          2,
        );
      }
    }
    const match = parsed.pathname.match(/^\/p\/([^/]+)\/review\/([^/]+)\/?$/);
    if (!match || !match[1] || !match[2]) {
      throw new AriError(
        `Could not extract program and submission ID from URL "${input}". Expected /p/<program>/review/<id>.`,
        "INVALID_TARGET",
        2,
      );
    }
    return {
      program: decodeURIComponent(match[1]),
      id: decodeURIComponent(match[2]),
    };
  }

  // Path: /p/<program>/review/<id>
  const pathMatch = trimmed.match(/^\/?p\/([^/]+)\/review\/([^/]+)\/?$/);
  if (pathMatch && pathMatch[1] && pathMatch[2]) {
    return {
      program: decodeURIComponent(pathMatch[1]),
      id: decodeURIComponent(pathMatch[2]),
    };
  }

  // Shorthand: <program>/<id>
  const slashMatch = trimmed.match(/^([^/]+)\/([^/]+)$/);
  if (slashMatch && slashMatch[1] && slashMatch[2]) {
    return {
      program: slashMatch[1],
      id: slashMatch[2],
    };
  }

  // Bare <id> with explicit or default program
  if (!trimmed.includes("/")) {
    if (!defaultProgram) {
      throw new AriError(
        `Program is required for submission ID "${trimmed}". Pass -p <program>, use <program>/<id>, or set defaultProgram in config.json.`,
        "MISSING_PROGRAM",
        2,
      );
    }
    return {
      program: defaultProgram,
      id: trimmed,
    };
  }

  throw new AriError(
    `Could not parse submission target "${input}". Expected <id>, <program>/<id>, or /p/<program>/review/<id>.`,
    "INVALID_TARGET",
    2,
  );
}

export interface DataNodesResponse {
  url: string;
  raw: unknown;
  nodes: DecodedNode[];
  merged: Record<string, unknown>;
}

export interface QueueOptions {
  page?: number;
  sort?: "oldest" | "hours";
  track?: AriTrack;
}

export interface SessionVerification {
  authenticated: true;
  baseUrl: string;
  programCount: number | null;
}

export interface AriAdapterOptions {
  baseUrl: string;
  cookie: string;
  fetch?: typeof fetch;
  userAgent?: string;
}

function formatZodIssues(error: z.ZodError): string {
  const issues = error.issues.slice(0, 8).map((issue) => {
    const where = issue.path.length > 0 ? issue.path.join(".") : "root";
    return `${where}: ${issue.message}`;
  });
  if (error.issues.length > 8) {
    issues.push(`... (+${error.issues.length - 8} more)`);
  }
  return issues.join("; ");
}

function isAuthRedirectLocation(location: string): boolean {
  return AUTH_REDIRECT_PATTERN.test(location);
}

export class AriAdapter {
  readonly baseUrl: string;
  private readonly cookie: string;
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent: string;

  constructor(options: AriAdapterOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.cookie = options.cookie;
    this.fetchImpl = options.fetch ?? fetch;
    this.userAgent = options.userAgent ?? "ash-cli/0.0.0";
  }

  private async request(url: string): Promise<Response> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "GET",
        redirect: "manual",
        headers: {
          Accept: "application/json",
          Cookie: this.cookie,
          "User-Agent": this.userAgent,
        },
      });
    } catch (err) {
      throw new AriError(
        `Network error requesting ${url}: ${err instanceof Error ? err.message : String(err)}`,
        "ARI_NETWORK_ERROR",
        1,
        { cause: err },
      );
    }

    if (response.status === 401 || response.status === 403) {
      throw new AriAuthError(
        `Ari rejected the session cookie (HTTP ${response.status}). Run \`ash login\` to refresh credentials.`,
      );
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location") ?? "(unknown)";
      if (isAuthRedirectLocation(location)) {
        throw new AriAuthError(
          `Ari redirected to login (${location}). Your session cookie may be expired — run \`ash login\`.`,
        );
      }
      throw new AriRedirectError(location, response.status);
    }

    if (!response.ok) {
      throw new AriHttpError(response.status, url);
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("text/html")) {
      throw new AriAuthError(
        `Ari returned HTML instead of JSON for ${url}. Your session cookie may be invalid or expired — run \`ash login\`.`,
      );
    }

    return response;
  }

  private resolveJsonUrl(routePath: string): string {
    try {
      const base = new URL(this.baseUrl);
      const target = routePath.startsWith("http")
        ? new URL(routePath)
        : new URL(routePath.startsWith("/") ? routePath : `/${routePath}`, base);
      if (target.origin !== base.origin) {
        throw new AriError(
          `Refusing cross-origin request to "${routePath}" (expected origin ${base.origin}).`,
          "INVALID_TARGET",
          2,
        );
      }
      return target.toString();
    } catch (err) {
      if (err instanceof AriError) {
        throw err;
      }
      throw new AriError(`Invalid route path "${routePath}".`, "INVALID_TARGET", 2, { cause: err });
    }
  }

  private parseWithSchema<TWire, TDomain>(
    schema: z.ZodType<TWire>,
    mapper: (wire: TWire) => TDomain,
    value: unknown,
    context: string,
  ): TDomain {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
      throw new AriParseError(`Unexpected Ari payload for ${context}: ${formatZodIssues(parsed.error)}`);
    }
    return mapper(parsed.data);
  }

  async fetchRawData(routePath: string): Promise<{ url: string; raw: unknown }> {
    let url: string;
    try {
      url = buildDataUrl(this.baseUrl, routePath);
    } catch (err) {
      throw new AriParseError(err instanceof Error ? err.message : String(err), { cause: err });
    }

    const response = await this.request(url);
    const text = await response.text();
    try {
      return { url, raw: parseDataResponseText(text) };
    } catch (err) {
      throw new AriParseError(
        err instanceof Error ? err.message : String(err),
        { cause: err },
      );
    }
  }

  async fetchDataNodes(routePath: string): Promise<DataNodesResponse> {
    const { url, raw } = await this.fetchRawData(routePath);
    let decoded;
    try {
      decoded = decodeDevaluePayload(raw);
    } catch (err) {
      if (err instanceof DevalueDecodeError) {
        throw new AriParseError(`Failed to decode ${url}: ${err.message}`, { cause: err });
      }
      throw err;
    }

    if (decoded.type === "redirect") {
      if (isAuthRedirectLocation(decoded.location)) {
        throw new AriAuthError(
          `Ari redirected to login (${decoded.location}). Your session cookie may be expired — run \`ash login\`.`,
        );
      }
      throw new AriRedirectError(decoded.location, decoded.status);
    }

    if (decoded.type === "error") {
      const status = decoded.status ?? 500;
      const detail =
        typeof decoded.error === "object" && decoded.error !== null && "message" in decoded.error
          ? String((decoded.error as { message: unknown }).message)
          : undefined;
      if (status === 401 || status === 403) {
        throw new AriAuthError(detail ?? `Ari returned auth error (${status}).`);
      }
      throw new AriHttpError(status, url, detail ? `Ari error (${status}): ${detail}` : undefined);
    }

    return {
      url,
      raw,
      nodes: decoded.nodes,
      merged: mergeDataNodes(decoded.nodes),
    };
  }

  async fetchJson(routePath: string): Promise<{ url: string; data: unknown }> {
    const url = this.resolveJsonUrl(routePath);
    const response = await this.request(url);
    const text = await response.text();
    try {
      return { url, data: JSON.parse(text) };
    } catch (err) {
      throw new AriParseError(
        `Invalid JSON from ${url}: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    }
  }

  private assertNoErrorNodes(res: DataNodesResponse): void {
    const errNode = res.nodes.find((node): node is Extract<DecodedNode, { type: "error" }> => node.type === "error");
    if (!errNode) {
      return;
    }
    const status = errNode.status ?? 500;
    const detail =
      typeof errNode.error === "object" && errNode.error !== null && "message" in errNode.error
        ? String((errNode.error as { message: unknown }).message)
        : undefined;
    if (status === 401 || status === 403) {
      throw new AriAuthError(
        detail
          ? `Ari auth error (${status}): ${detail}. Run \`ash login\` to refresh credentials.`
          : `Ari rejected the session cookie (HTTP ${status}). Run \`ash login\` to refresh credentials.`,
      );
    }
    throw new AriHttpError(
      status,
      res.url,
      detail ? `Ari error (${status}) for ${res.url}: ${detail}` : undefined,
    );
  }

  async verifySession(): Promise<SessionVerification> {
    const res = await this.fetchDataNodes("/programs");
    this.assertNoErrorNodes(res);

    // Ari returns HTTP 200 with `{ user: null }` when unauthenticated.
    const userParse = rawAriUserEnvelopeSchema.safeParse(res.merged);
    if (userParse.success && userParse.data.user === null) {
      throw new AriAuthError(
        "Ari session is not authenticated (user is null). Run `ash login` with a fresh session cookie.",
      );
    }

    const programsParse = rawAriProgramsSchema.safeParse(res.merged);
    if (programsParse.success) {
      const programs = mapAriPrograms(programsParse.data);
      return {
        authenticated: true,
        baseUrl: this.baseUrl,
        programCount: programs.length,
      };
    }

    if (!userParse.success || userParse.data.user === null) {
      throw new AriAuthError(
        "Could not confirm authenticated Ari session from /programs. Run `ash login` to refresh credentials.",
      );
    }

    return {
      authenticated: true,
      baseUrl: this.baseUrl,
      programCount: null,
    };
  }

  async getCurrentUser(): Promise<{ id: string; name?: string; email?: string; slackId?: string } | null> {
    const res = await this.fetchDataNodes("/");
    const user = res.merged.user;
    if (!user || typeof user !== "object") {
      return null;
    }
    const candidate = user as { id?: unknown; name?: unknown; email?: unknown; slackId?: unknown };
    if (typeof candidate.id !== "string") {
      return null;
    }
    return {
      id: candidate.id,
      ...(typeof candidate.name === "string" ? { name: candidate.name } : {}),
      ...(typeof candidate.email === "string" ? { email: candidate.email } : {}),
      ...(typeof candidate.slackId === "string" ? { slackId: candidate.slackId } : {}),
    };
  }

  async listPrograms(): Promise<AriPrograms> {
    const res = await this.fetchDataNodes("/programs");
    this.assertNoErrorNodes(res);

    const userParse = rawAriUserEnvelopeSchema.safeParse(res.merged);
    if (userParse.success && userParse.data.user === null) {
      throw new AriAuthError(
        "Ari session is not authenticated (user is null). Run `ash login` with a fresh session cookie.",
      );
    }

    return this.parseWithSchema(
      rawAriProgramsSchema,
      mapAriPrograms,
      res.merged,
      "/programs",
    );
  }

  async getQueue(program: string, options: QueueOptions = {}): Promise<AriProgramQueue> {
    const params = new URLSearchParams();
    if (options.page !== undefined) {
      params.set("page", String(options.page));
    }
    if (options.sort !== undefined) {
      params.set("sort", options.sort);
    }
    if (options.track !== undefined) {
      params.set("track", options.track);
    }
    const qs = params.toString();
    const route = `/p/${encodeURIComponent(program)}/queue${qs ? `?${qs}` : ""}`;
    const res = await this.fetchDataNodes(route);
    this.assertNoErrorNodes(res);
    return this.parseWithSchema(
      rawAriProgramQueueSchema,
      mapAriProgramQueue,
      res.merged,
      route,
    );
  }

  async getReviewed(
    program: string,
    options: {
      page?: number;
      decisions?: Array<"approved" | "changes" | "rejected" | "reverted">;
    } = {},
  ): Promise<AriProgramReviewed> {
    const params = new URLSearchParams();
    if (options.page !== undefined) {
      params.set("page", String(options.page));
    }
    if (options.decisions && options.decisions.length > 0) {
      for (const d of options.decisions) {
        params.append("decision", d);
      }
    }
    const qs = params.toString();
    const route = `/p/${encodeURIComponent(program)}/reviewed${qs ? `?${qs}` : ""}`;
    const res = await this.fetchDataNodes(route);
    this.assertNoErrorNodes(res);
    return this.parseWithSchema(
      rawAriProgramReviewedSchema,
      mapAriProgramReviewed,
      res.merged,
      route,
    );
  }

  async getProject(program: string, id: string): Promise<AriProject> {
    const route = `/p/${encodeURIComponent(program)}/review/${encodeURIComponent(id)}`;
    const res = await this.fetchDataNodes(route);
    this.assertNoErrorNodes(res);
    return this.parseWithSchema(rawAriProjectSchema, mapAriProject, res.merged, route);
  }

  async getTimeline(program: string, id: string): Promise<AriProjectTimeline> {
    const route = `/p/${encodeURIComponent(program)}/review/${encodeURIComponent(id)}/timeline`;
    const { data } = await this.fetchJson(route);
    return this.parseWithSchema(
      rawAriProjectTimelineSchema,
      mapAriProjectTimeline,
      data,
      route,
    );
  }

  async getMakers(program: string, id: string): Promise<AriProjectMakers> {
    const route = `/p/${encodeURIComponent(program)}/review/${encodeURIComponent(id)}/maker`;
    const { data } = await this.fetchJson(route);
    return this.parseWithSchema(
      rawAriProjectMakersSchema,
      mapAriProjectMakers,
      data,
      route,
    );
  }

  async getReadme(program: string, id: string): Promise<AriProjectReadme> {
    const route = `/p/${encodeURIComponent(program)}/review/${encodeURIComponent(id)}/readme`;
    const { data } = await this.fetchJson(route);
    return this.parseWithSchema(
      rawAriProjectReadmeSchema,
      mapAriProjectReadme,
      data,
      route,
    );
  }

  async saveDraft(
    program: string,
    id: string,
    draft: AriDecisionDraft,
  ): Promise<{ ok: true }> {
    const parsedDraft = ariDecisionDraftSchema.parse(draft);
    const route = `/p/${encodeURIComponent(program)}/review/${encodeURIComponent(id)}/draft`;
    const url = this.resolveJsonUrl(route);
    const origin = new URL(this.baseUrl).origin;

    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: "POST",
        redirect: "manual",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Cookie: this.cookie,
          Origin: origin,
          "User-Agent": this.userAgent,
        },
        body: JSON.stringify(parsedDraft),
      });
    } catch (err) {
      throw new AriError(
        `Network error requesting ${url}: ${err instanceof Error ? err.message : String(err)}`,
        "ARI_NETWORK_ERROR",
        1,
        { cause: err },
      );
    }

    if (response.status === 401 || response.status === 403) {
      throw new AriAuthError(
        `Ari rejected the session cookie (HTTP ${response.status}). Run \`ash login\` to refresh credentials.`,
      );
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location") ?? "(unknown)";
      if (isAuthRedirectLocation(location)) {
        throw new AriAuthError(
          `Ari redirected to login (${location}). Your session cookie may be expired — run \`ash login\`.`,
        );
      }
      throw new AriRedirectError(location, response.status);
    }

    if (!response.ok) {
      let bodyError: string | undefined;
      try {
        const errBody = (await response.json()) as { error?: unknown } | null;
        if (errBody && typeof errBody.error === "string" && errBody.error.trim()) {
          bodyError = errBody.error.trim();
        }
      } catch {
        // Ignore non-JSON error bodies.
      }
      if (response.status === 409) {
        throw new AriHttpError(
          409,
          url,
          bodyError === "locked"
            ? "Another reviewer currently holds the claim in Ari — draft could not be saved."
            : bodyError
              ? `Ari rejected draft (409): ${bodyError}`
              : undefined,
        );
      }
      if (response.status === 404) {
        throw new AriHttpError(404, url, "Submission not found in Ari.");
      }
      throw new AriHttpError(
        response.status,
        url,
        bodyError ? `Ari error (${response.status}): ${bodyError}` : undefined,
      );
    }

    const contentType = response.headers.get("content-type") ?? "";
    if (contentType.includes("text/html")) {
      throw new AriAuthError(
        `Ari returned HTML instead of JSON for ${url}. Your session cookie may be invalid or expired — run \`ash login\`.`,
      );
    }

    return { ok: true };
  }
}
