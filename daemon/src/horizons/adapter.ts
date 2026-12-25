import { DEFAULT_HORIZONS_BASE_URL } from "@ash/shared";
import { z } from "zod";

export class HorizonsError extends Error {
  readonly code: string;

  constructor(message: string, code = "HORIZONS_ERROR", options?: ErrorOptions) {
    super(message, options);
    this.name = "HorizonsError";
    this.code = code;
  }
}

export class HorizonsAuthError extends HorizonsError {
  constructor(message: string, options?: ErrorOptions) {
    super(message, "HORIZONS_AUTH_ERROR", options);
    this.name = "HorizonsAuthError";
  }
}

const horizonsMeSchema = z
  .object({
    userId: z.union([z.number(), z.string()]).optional(),
    id: z.union([z.number(), z.string()]).optional(),
    email: z.string().optional(),
    name: z.string().optional(),
    firstName: z.string().optional(),
    lastName: z.string().optional(),
    roles: z.array(z.string()).optional(),
  })
  .passthrough();

const horizonsPastReviewEntrySchema = z
  .object({
    submissionId: z.number(),
    projectId: z.number(),
    projectTitle: z.string(),
    projectType: z.string().optional(),
    reviewerId: z.string().nullable().optional(),
    reviewerName: z.string().optional(),
    approvalStatus: z.string(),
    reviewPassed: z.boolean().nullable().optional(),
    approvedHours: z.number().nullable().optional(),
    hackatimeHours: z.number().nullable().optional(),
    reviewedAt: z.string().nullable().optional(),
  })
  .passthrough();

const horizonsPastReviewsResponseSchema = z.object({
  currentReviewerId: z.number(),
  reviews: z.array(horizonsPastReviewEntrySchema),
});
export type HorizonsPastReviewsResponse = z.infer<typeof horizonsPastReviewsResponseSchema>;

const horizonsSubmissionDetailSchema = z
  .object({
    submissionId: z.number(),
    projectId: z.number(),
    approvalStatus: z.string(),
    reviewPassed: z.boolean().nullable().optional(),
    reviewedAt: z.string().nullable().optional(),
    approvedHours: z.number().nullable().optional(),
    hackatimeHours: z.number().nullable().optional(),
    aiHours: z.number().nullable().optional(),
    aiReductionApplied: z.boolean().optional(),
    userFeedback: z.string().nullable().optional(),
    reviewerAnalysis: z.string().nullable().optional(),
    project: z
      .object({
        projectTitle: z.string(),
        projectType: z.string().optional(),
        description: z.string().nullable().optional(),
      })
      .passthrough(),
  })
  .passthrough();
export type HorizonsSubmissionDetail = z.infer<typeof horizonsSubmissionDetailSchema>;

export interface HorizonsUser {
  userId?: number | string;
  email?: string;
  name?: string;
  roles?: string[];
}

export interface HorizonsAdapterOptions {
  baseUrl?: string;
  cookie: string;
  fetch?: typeof fetch;
}

export class HorizonsAdapter {
  readonly baseUrl: string;
  private readonly cookie: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: HorizonsAdapterOptions) {
    this.baseUrl = (options.baseUrl ?? DEFAULT_HORIZONS_BASE_URL).replace(/\/+$/, "");
    this.cookie = options.cookie;
    this.fetchImpl = options.fetch ?? fetch;
  }

  private async requestJson(pathname: string): Promise<unknown> {
    const url = `${this.baseUrl}${pathname.startsWith("/") ? pathname : `/${pathname}`}`;
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: "GET",
        redirect: "manual",
        headers: {
          Accept: "application/json",
          Cookie: this.cookie,
          "User-Agent": "ash-daemon/0.1",
        },
      });
    } catch (err) {
      throw new HorizonsError(
        `Network error requesting ${url}: ${err instanceof Error ? err.message : String(err)}`,
        "HORIZONS_NETWORK_ERROR",
        { cause: err },
      );
    }

    if (res.status === 401 || res.status === 403) {
      throw new HorizonsAuthError(
        `Horizons rejected the session cookie (HTTP ${res.status}). Check your sessionId cookie.`,
      );
    }
    if (res.status >= 300 && res.status < 400) {
      throw new HorizonsAuthError(
        `Horizons redirected (${res.status}) to ${res.headers.get("location") ?? "login"}. Check your sessionId cookie.`,
      );
    }
    if (!res.ok) {
      throw new HorizonsError(`Horizons returned HTTP ${res.status} for ${url}.`);
    }

    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("text/html")) {
      throw new HorizonsAuthError(
        `Horizons returned HTML instead of JSON for ${url}. Your session cookie may be invalid or expired.`,
      );
    }

    try {
      return await res.json();
    } catch (err) {
      throw new HorizonsError(
        `Invalid JSON from Horizons (${url}): ${err instanceof Error ? err.message : String(err)}`,
        "HORIZONS_PARSE_ERROR",
        { cause: err },
      );
    }
  }

  async verifySession(): Promise<HorizonsUser> {
    const data = await this.requestJson("/api/user/auth/me");
    const parsed = horizonsMeSchema.safeParse(data);
    if (!parsed.success) {
      throw new HorizonsError("Unexpected /api/user/auth/me payload from Horizons.");
    }
    const u = parsed.data;
    const derivedName =
      u.name ?? ([u.firstName, u.lastName].filter(Boolean).join(" ").trim() || undefined);
    return {
      ...(u.userId !== undefined ? { userId: u.userId } : u.id !== undefined ? { userId: u.id } : {}),
      ...(u.email ? { email: u.email } : {}),
      ...(derivedName ? { name: derivedName } : {}),
      ...(u.roles ? { roles: u.roles } : {}),
    };
  }

  async getPastReviews(): Promise<HorizonsPastReviewsResponse> {
    const data = await this.requestJson("/api/reviewer/past-reviews");
    const parsed = horizonsPastReviewsResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw new HorizonsError(
        `Unexpected /api/reviewer/past-reviews payload from Horizons: ${parsed.error.issues[0]?.message ?? "invalid shape"}`,
      );
    }
    return parsed.data;
  }

  async getSubmissionDetail(submissionId: number): Promise<HorizonsSubmissionDetail> {
    const data = await this.requestJson(`/api/reviewer/submissions/${submissionId}`);
    const parsed = horizonsSubmissionDetailSchema.safeParse(data);
    if (!parsed.success) {
      throw new HorizonsError(
        `Unexpected /api/reviewer/submissions/${submissionId} payload from Horizons: ${parsed.error.issues[0]?.message ?? "invalid shape"}`,
      );
    }
    return parsed.data;
  }
}
