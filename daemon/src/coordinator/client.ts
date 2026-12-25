import { z } from "zod";
import {
  DaemonLeaseSchema,
  DaemonRegisterResponseSchema,
  GlobalCheckReportSchema,
  LeaseAcquireResponseSchema,
  LeaseTransferResponseSchema,
  LearningContextSchema,
  ProjectAssignmentSchema,
  ReviewEditLogSchema,
  ReviewerCommentSchema,
  ReviewerPreferencesSchema,
  ReviewerStyleProfileSchema,
  TranscriptEntrySchema,
  type AuditUploadRequest,
  type DaemonLease,
  type DaemonLeaseStatus,
  type DaemonRegisterRequest,
  type DaemonRegisterResponse,
  type GlobalCheckReport,
  type GlobalCheckReportCreate,
  type LeaseAcquireRequest,
  type LeaseTransferRequest,
  type LearningContext,
  type ProjectAssignment,
  type RecommendationUploadRequest,
  type ReviewEditLog,
  type ReviewerComment,
  type ReviewerPreferences,
  type ReviewerStyleProfile,
  type TranscriptAppendRequest,
  type TranscriptEntry,
} from "@ash/shared";

export class CoordinatorHttpError extends Error {
  readonly code = "COORDINATOR_ERROR";
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "CoordinatorHttpError";
    this.status = status;
  }
}

export class LeaseConflictError extends Error {
  readonly code = "LEASE_CONFLICT";
  readonly exitCode = 4;
  readonly lease: DaemonLease;
  readonly reason: string;

  constructor(lease: DaemonLease, reason: string) {
    super(reason);
    this.name = "LeaseConflictError";
    this.lease = lease;
    this.reason = reason;
  }
}

export interface CoordinatorClientOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
}

const assignmentsListSchema = z.object({
  assignments: z.array(ProjectAssignmentSchema),
});

const leaseOkSchema = z.object({
  ok: z.literal(true),
  lease: DaemonLeaseSchema,
});

const transcriptResponseSchema = z.object({
  sessionId: z.string(),
  entries: z.array(TranscriptEntrySchema),
});

const preferencesResponseSchema = z.object({
  ok: z.literal(true),
  preferences: ReviewerPreferencesSchema,
});

const learningContextResponseSchema = z.object({
  ok: z.literal(true),
  context: LearningContextSchema,
});

const styleProfileResponseSchema = z.object({
  ok: z.literal(true),
  styleProfile: ReviewerStyleProfileSchema.nullable(),
});

const editsListResponseSchema = z.object({
  ok: z.literal(true),
  edits: z.array(ReviewEditLogSchema),
});

const markAnalyzedResponseSchema = z.object({
  ok: z.literal(true),
  marked: z.number().int().nonnegative(),
});

const globalReportResponseSchema = z.object({
  ok: z.literal(true),
  report: GlobalCheckReportSchema,
});

const reviewerCommentsResponseSchema = z.object({
  ok: z.literal(true),
  comments: z.array(ReviewerCommentSchema),
});

export class CoordinatorClient {
  readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: CoordinatorClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async requestJson(
    method: string,
    pathname: string,
    body?: unknown,
  ): Promise<{ status: number; data: unknown }> {
    const res = await this.fetchImpl(`${this.baseUrl}${pathname}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });

    const text = await res.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { error: text };
      }
    }
    return { status: res.status, data };
  }

  private assertOk(status: number, data: unknown, context: string): void {
    if (status >= 200 && status < 300) return;
    const msg =
      typeof data === "object" && data !== null && "error" in data
        ? String((data as { error: unknown }).error)
        : `HTTP ${status}`;
    throw new CoordinatorHttpError(status, `${context}: ${msg}`);
  }

  async register(input: DaemonRegisterRequest): Promise<DaemonRegisterResponse> {
    const { status, data } = await this.requestJson("POST", "/api/v1/daemons/register", input);
    this.assertOk(status, data, "Coordinator register failed");
    return DaemonRegisterResponseSchema.parse(data);
  }

  async acquireLease(input: LeaseAcquireRequest): Promise<DaemonLease> {
    const { status, data } = await this.requestJson("POST", "/api/v1/leases/acquire", input);
    if (status === 409) {
      const parsed = LeaseAcquireResponseSchema.parse(data);
      if (!parsed.acquired) {
        throw new LeaseConflictError(parsed.lease, parsed.reason);
      }
    }
    this.assertOk(status, data, "Acquire lease failed");
    const parsed = LeaseAcquireResponseSchema.parse(data);
    if (!parsed.acquired) {
      throw new LeaseConflictError(parsed.lease, parsed.reason);
    }
    return parsed.lease;
  }

  async heartbeatLease(
    programSlug: string,
    projectId: string,
    daemonId: string,
    statusValue: DaemonLeaseStatus,
    ttlMs?: number,
  ): Promise<DaemonLease> {
    const { status, data } = await this.requestJson(
      "POST",
      `/api/v1/leases/${encodeURIComponent(programSlug)}/${encodeURIComponent(projectId)}/heartbeat`,
      { daemonId, status: statusValue, ...(ttlMs ? { ttlMs } : {}) },
    );
    this.assertOk(status, data, "Lease heartbeat failed");
    return leaseOkSchema.parse(data).lease;
  }

  async releaseLease(
    programSlug: string,
    projectId: string,
    daemonId: string,
    releaseStatus: "idle" | "completed" | "released" = "released",
  ): Promise<DaemonLease> {
    const { status, data } = await this.requestJson(
      "POST",
      `/api/v1/leases/${encodeURIComponent(programSlug)}/${encodeURIComponent(projectId)}/release`,
      { daemonId, status: releaseStatus },
    );
    this.assertOk(status, data, "Release lease failed");
    return leaseOkSchema.parse(data).lease;
  }

  async transferLease(
    programSlug: string,
    projectId: string,
    input: LeaseTransferRequest,
  ): Promise<DaemonLease> {
    const { status, data } = await this.requestJson(
      "POST",
      `/api/v1/leases/${encodeURIComponent(programSlug)}/${encodeURIComponent(projectId)}/transfer`,
      input,
    );
    if (status === 409) {
      const parsed = LeaseTransferResponseSchema.parse(data);
      if (!parsed.transferred) {
        throw new LeaseConflictError(parsed.lease, parsed.reason);
      }
    }
    this.assertOk(status, data, "Transfer lease failed");
    const parsed = LeaseTransferResponseSchema.parse(data);
    if (!parsed.transferred) {
      throw new LeaseConflictError(parsed.lease, parsed.reason);
    }
    return parsed.lease;
  }

  async listAssignments(programSlug?: string): Promise<ProjectAssignment[]> {
    const query = programSlug ? `?program=${encodeURIComponent(programSlug)}` : "";
    const { status, data } = await this.requestJson("GET", `/api/v1/assignments${query}`);
    this.assertOk(status, data, "List assignments failed");
    return assignmentsListSchema.parse(data).assignments;
  }

  async getProjectSnapshot(programSlug: string, projectId: string): Promise<unknown> {
    const { status, data } = await this.requestJson(
      "GET",
      `/api/v1/projects/${encodeURIComponent(programSlug)}/${encodeURIComponent(projectId)}`,
    );
    this.assertOk(status, data, "Get project snapshot failed");
    return data;
  }

  async getTranscript(sessionId: string): Promise<TranscriptEntry[]> {
    const { status, data } = await this.requestJson(
      "GET",
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/transcript`,
    );
    this.assertOk(status, data, "Get transcript failed");
    return transcriptResponseSchema.parse(data).entries;
  }

  async uploadAudit(input: AuditUploadRequest): Promise<void> {
    const { status, data } = await this.requestJson("POST", "/api/v1/audits", input);
    this.assertOk(status, data, "Upload audit failed");
  }

  async uploadRecommendation(input: RecommendationUploadRequest): Promise<void> {
    const { status, data } = await this.requestJson("POST", "/api/v1/recommendations", input);
    this.assertOk(status, data, "Upload recommendation failed");
  }

  async appendTranscript(input: TranscriptAppendRequest): Promise<void> {
    const { status, data } = await this.requestJson("POST", "/api/v1/transcripts", input);
    this.assertOk(status, data, "Append transcript failed");
  }

  async getPreferences(): Promise<ReviewerPreferences> {
    const { status, data } = await this.requestJson("GET", "/api/v1/preferences");
    this.assertOk(status, data, "Get preferences failed");
    return preferencesResponseSchema.parse(data).preferences;
  }

  async getLearningContext(programSlug: string): Promise<LearningContext> {
    const { status, data } = await this.requestJson(
      "GET",
      `/api/v1/learning/context?program=${encodeURIComponent(programSlug)}`,
    );
    this.assertOk(status, data, "Get learning context failed");
    return learningContextResponseSchema.parse(data).context;
  }

  async saveStyleProfile(profile: ReviewerStyleProfile): Promise<ReviewerStyleProfile> {
    const { status, data } = await this.requestJson("PUT", "/api/v1/learning/style", profile);
    this.assertOk(status, data, "Save style profile failed");
    const saved = styleProfileResponseSchema.parse(data).styleProfile;
    if (!saved) {
      throw new CoordinatorHttpError(500, "Save style profile returned null.");
    }
    return saved;
  }

  async getStyleProfile(): Promise<ReviewerStyleProfile | null> {
    const { status, data } = await this.requestJson("GET", "/api/v1/learning/style");
    this.assertOk(status, data, "Get style profile failed");
    return styleProfileResponseSchema.parse(data).styleProfile;
  }

  async getRecentEdits(
    opts: { limit?: number; onlyUnanalyzed?: boolean } = {},
  ): Promise<ReviewEditLog[]> {
    const qs = new URLSearchParams();
    if (opts.limit !== undefined) qs.set("limit", String(opts.limit));
    if (opts.onlyUnanalyzed) qs.set("onlyUnanalyzed", "true");
    const query = qs.toString();
    const { status, data } = await this.requestJson(
      "GET",
      `/api/v1/learning/edits${query ? `?${query}` : ""}`,
    );
    this.assertOk(status, data, "Get recent edits failed");
    return editsListResponseSchema.parse(data).edits;
  }

  async markEditsAnalyzed(editIds: string[], changeSummary?: string): Promise<number> {
    const { status, data } = await this.requestJson(
      "POST",
      "/api/v1/learning/edits/mark-analyzed",
      { editIds, ...(changeSummary ? { changeSummary } : {}) },
    );
    this.assertOk(status, data, "Mark edits analyzed failed");
    return markAnalyzedResponseSchema.parse(data).marked;
  }

  async createGlobalCheckReport(input: GlobalCheckReportCreate): Promise<GlobalCheckReport> {
    const { status, data } = await this.requestJson(
      "POST",
      "/api/v1/learning/global-reports",
      input,
    );
    this.assertOk(status, data, "Create global check report failed");
    return globalReportResponseSchema.parse(data).report;
  }

  async listReviewerComments(programSlug: string, projectId: string): Promise<ReviewerComment[]> {
    const { status, data } = await this.requestJson(
      "GET",
      `/api/v1/projects/${encodeURIComponent(programSlug)}/${encodeURIComponent(projectId)}/comments`,
    );
    this.assertOk(status, data, "List reviewer comments failed");
    return reviewerCommentsResponseSchema.parse(data).comments;
  }
}
