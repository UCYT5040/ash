import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import {
  AcpAvailableCommandSchema,
  AcpSessionSchema,
  CheckResultSchema,
  HumanReviewSchema,
  RecommendationSchema,
  TranscriptEntrySchema,
  type AcpAvailableCommand,
  type AcpSession,
  type AcpSessionStatus,
  type CheckEvidence,
  type CheckSeverity,
  type CheckStatus,
  type DemoRecipe,
  type HumanReview,
  type Recommendation,
  type TranscriptEntry,
  type TranscriptEntryKind,
} from "@ash/shared";
import { getAuditsDbPath } from "../config/paths";

interface AcpSessionRow {
  session_id: string;
  acp_session_id: string | null;
  program_slug: string;
  project_id: string;
  owner_reviewer_id: string;
  owner_daemon_id: string;
  handed_off_from_session_id: string | null;
  status: string;
  last_commit_sha: string | null;
  created_at: string;
  updated_at: string;
}

interface TranscriptRow {
  seq: number;
  at: string;
  session_id: string;
  kind: string;
  content: string;
  metadata_json: string | null;
}

interface RecommendationRow {
  recommendation_id: string;
  project_id: string;
  program_slug: string;
  commit_sha: string;
  session_id: string;
  created_at: string;
  payload_json: string;
}

interface HumanReviewRow {
  recommendation_id: string;
  project_id: string;
  program_slug: string;
  updated_at: string;
  payload_json: string;
}

interface RecipeRow {
  program_slug: string;
  project_id: string;
  recipe_json: string;
  updated_at: string;
}

interface AcpCheckResultRow {
  session_id: string;
  check_id: string;
  status: string;
  severity: string;
  summary: string;
  evidence_json: string | null;
  updated_at: string;
}

export interface StoredAcpCheckResult {
  sessionId: string;
  checkId: string;
  status: CheckStatus;
  severity: CheckSeverity;
  summary: string;
  evidence?: CheckEvidence[];
  updatedAt: string;
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS acp_sessions (
    session_id TEXT PRIMARY KEY,
    acp_session_id TEXT,
    program_slug TEXT NOT NULL,
    project_id TEXT NOT NULL,
    owner_reviewer_id TEXT NOT NULL,
    owner_daemon_id TEXT NOT NULL,
    handed_off_from_session_id TEXT,
    status TEXT NOT NULL,
    last_commit_sha TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_acp_sessions_project
    ON acp_sessions (program_slug, project_id, updated_at DESC);

  CREATE TABLE IF NOT EXISTS acp_transcripts (
    session_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    at TEXT NOT NULL,
    kind TEXT NOT NULL,
    content TEXT NOT NULL,
    metadata_json TEXT,
    PRIMARY KEY (session_id, seq)
  );

  CREATE TABLE IF NOT EXISTS recommendations (
    recommendation_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    program_slug TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    session_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_recommendations_project
    ON recommendations (program_slug, project_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS human_reviews (
    recommendation_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    program_slug TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS demo_recipes (
    program_slug TEXT NOT NULL,
    project_id TEXT NOT NULL,
    recipe_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (program_slug, project_id)
  );

  CREATE TABLE IF NOT EXISTS acp_check_results (
    session_id TEXT NOT NULL,
    check_id TEXT NOT NULL,
    status TEXT NOT NULL,
    severity TEXT NOT NULL,
    summary TEXT NOT NULL,
    evidence_json TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (session_id, check_id)
  );

  CREATE TABLE IF NOT EXISTS acp_available_commands (
    program_slug TEXT NOT NULL,
    project_id TEXT NOT NULL,
    commands_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (program_slug, project_id)
  );

  CREATE TABLE IF NOT EXISTS acp_provider_commands (
    provider TEXT PRIMARY KEY,
    commands_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
`;

function rowToSession(row: AcpSessionRow): AcpSession {
  return AcpSessionSchema.parse({
    sessionId: row.session_id,
    acpSessionId: row.acp_session_id,
    programSlug: row.program_slug,
    projectId: row.project_id,
    ownerReviewerId: row.owner_reviewer_id,
    ownerDaemonId: row.owner_daemon_id,
    handedOffFromSessionId: row.handed_off_from_session_id,
    status: row.status,
    lastCommitSha: row.last_commit_sha,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  });
}

function rowToTranscript(row: TranscriptRow): TranscriptEntry {
  return TranscriptEntrySchema.parse({
    seq: row.seq,
    at: row.at,
    sessionId: row.session_id,
    kind: row.kind,
    content: row.content,
    ...(row.metadata_json ? { metadata: JSON.parse(row.metadata_json) as Record<string, unknown> } : {}),
  });
}

export interface AcpStore {
  upsertSession(session: AcpSession): void;
  getSession(sessionId: string): AcpSession | null;
  getLatestSession(programSlug: string, projectId: string): AcpSession | null;
  listSessions(programSlug: string, projectId: string): AcpSession[];
  updateSessionStatus(sessionId: string, status: AcpSessionStatus, opts?: { acpSessionId?: string | null; lastCommitSha?: string | null }): void;

  appendTranscript(
    sessionId: string,
    kind: TranscriptEntryKind,
    content: string,
    metadata?: Record<string, unknown>,
  ): TranscriptEntry;
  getTranscript(sessionId: string): TranscriptEntry[];

  saveRecommendation(recommendation: Recommendation): void;
  getRecommendation(recommendationId: string): Recommendation | null;
  getLatestRecommendation(programSlug: string, projectId: string): Recommendation | null;

  saveHumanReview(review: HumanReview): void;
  getHumanReview(recommendationId: string): HumanReview | null;

  saveDemoRecipe(programSlug: string, projectId: string, recipe: DemoRecipe): void;
  getDemoRecipe(programSlug: string, projectId: string): DemoRecipe | null;

  saveAcpCheckResult(result: StoredAcpCheckResult): void;
  getAcpCheckResults(sessionId: string): StoredAcpCheckResult[];

  saveAvailableCommands(programSlug: string, projectId: string, commands: AcpAvailableCommand[]): void;
  getAvailableCommands(programSlug: string, projectId: string): AcpAvailableCommand[];

  saveProviderCommands(provider: string, commands: AcpAvailableCommand[]): void;
  getProviderCommands(provider: string): AcpAvailableCommand[];

  clearProject(
    programSlug: string,
    projectId: string,
  ): { sessions: number; recommendations: number; checks: number; recipes: number };
  clearAll(): { sessions: number; recommendations: number; checks: number; recipes: number };

  close(): void;
}

export class SqliteAcpStore implements AcpStore {
  readonly dbPath: string;
  private readonly db: Database;

  constructor(dbPath: string = getAuditsDbPath()) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath, { create: true });
    this.db.run("PRAGMA journal_mode = WAL;");
    this.db.run("PRAGMA busy_timeout = 5000;");
    this.db.run(SCHEMA_SQL);
  }

  upsertSession(session: AcpSession): void {
    const validated = AcpSessionSchema.parse(session);
    this.db
      .query(
        `INSERT INTO acp_sessions (
           session_id,
           acp_session_id,
           program_slug,
           project_id,
           owner_reviewer_id,
           owner_daemon_id,
           handed_off_from_session_id,
           status,
           last_commit_sha,
           created_at,
           updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET
           acp_session_id = excluded.acp_session_id,
           owner_reviewer_id = excluded.owner_reviewer_id,
           owner_daemon_id = excluded.owner_daemon_id,
           handed_off_from_session_id = excluded.handed_off_from_session_id,
           status = excluded.status,
           last_commit_sha = excluded.last_commit_sha,
           updated_at = excluded.updated_at`,
      )
      .run(
        validated.sessionId,
        validated.acpSessionId,
        validated.programSlug,
        validated.projectId,
        validated.ownerReviewerId,
        validated.ownerDaemonId,
        validated.handedOffFromSessionId ?? null,
        validated.status,
        validated.lastCommitSha ?? null,
        validated.createdAt,
        validated.updatedAt,
      );
  }

  getSession(sessionId: string): AcpSession | null {
    const row = this.db
      .query<AcpSessionRow, [string]>("SELECT * FROM acp_sessions WHERE session_id = ? LIMIT 1")
      .get(sessionId);
    return row ? rowToSession(row) : null;
  }

  getLatestSession(programSlug: string, projectId: string): AcpSession | null {
    const row = this.db
      .query<AcpSessionRow, [string, string]>(
        `SELECT * FROM acp_sessions
         WHERE program_slug = ? AND project_id = ?
         ORDER BY updated_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(programSlug, projectId);
    return row ? rowToSession(row) : null;
  }

  listSessions(programSlug: string, projectId: string): AcpSession[] {
    return this.db
      .query<AcpSessionRow, [string, string]>(
        `SELECT * FROM acp_sessions
         WHERE program_slug = ? AND project_id = ?
         ORDER BY created_at DESC, rowid DESC`,
      )
      .all(programSlug, projectId)
      .map(rowToSession);
  }

  updateSessionStatus(
    sessionId: string,
    status: AcpSessionStatus,
    opts: { acpSessionId?: string | null; lastCommitSha?: string | null } = {},
  ): void {
    const existing = this.getSession(sessionId);
    if (!existing) {
      throw new Error(`ACP session "${sessionId}" not found.`);
    }
    this.upsertSession({
      ...existing,
      status,
      acpSessionId: opts.acpSessionId !== undefined ? opts.acpSessionId : existing.acpSessionId,
      lastCommitSha: opts.lastCommitSha !== undefined ? opts.lastCommitSha : existing.lastCommitSha,
      updatedAt: new Date().toISOString(),
    });
  }

  appendTranscript(
    sessionId: string,
    kind: TranscriptEntryKind,
    content: string,
    metadata?: Record<string, unknown>,
  ): TranscriptEntry {
    const maxRow = this.db
      .query<{ max_seq: number | null }, [string]>(
        "SELECT MAX(seq) AS max_seq FROM acp_transcripts WHERE session_id = ?",
      )
      .get(sessionId);
    const seq = maxRow?.max_seq !== null && maxRow?.max_seq !== undefined ? maxRow.max_seq + 1 : 0;
    const entry = TranscriptEntrySchema.parse({
      seq,
      at: new Date().toISOString(),
      sessionId,
      kind,
      content,
      ...(metadata ? { metadata } : {}),
    });

    this.db
      .query(
        `INSERT INTO acp_transcripts (session_id, seq, at, kind, content, metadata_json)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.sessionId,
        entry.seq,
        entry.at,
        entry.kind,
        entry.content,
        entry.metadata ? JSON.stringify(entry.metadata) : null,
      );

    return entry;
  }

  getTranscript(sessionId: string): TranscriptEntry[] {
    return this.db
      .query<TranscriptRow, [string]>(
        "SELECT * FROM acp_transcripts WHERE session_id = ? ORDER BY seq ASC",
      )
      .all(sessionId)
      .map(rowToTranscript);
  }

  saveRecommendation(recommendation: Recommendation): void {
    const validated = RecommendationSchema.parse(recommendation);
    // Recommendations are immutable ACP outputs: reject accidental overwrite.
    this.db
      .query(
        `INSERT INTO recommendations (
           recommendation_id, project_id, program_slug, commit_sha, session_id, created_at, payload_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        validated.recommendationId,
        validated.projectId,
        validated.programSlug,
        validated.commitSha,
        validated.sessionId,
        validated.createdAt,
        JSON.stringify(validated),
      );
  }

  getRecommendation(recommendationId: string): Recommendation | null {
    const row = this.db
      .query<RecommendationRow, [string]>(
        "SELECT * FROM recommendations WHERE recommendation_id = ? LIMIT 1",
      )
      .get(recommendationId);
    return row ? RecommendationSchema.parse(JSON.parse(row.payload_json)) : null;
  }

  getLatestRecommendation(programSlug: string, projectId: string): Recommendation | null {
    const row = this.db
      .query<RecommendationRow, [string, string]>(
        `SELECT * FROM recommendations
         WHERE program_slug = ? AND project_id = ?
         ORDER BY created_at DESC, rowid DESC
         LIMIT 1`,
      )
      .get(programSlug, projectId);
    return row ? RecommendationSchema.parse(JSON.parse(row.payload_json)) : null;
  }

  saveHumanReview(review: HumanReview): void {
    const validated = HumanReviewSchema.parse(review);
    this.db
      .query(
        `INSERT INTO human_reviews (
           recommendation_id, project_id, program_slug, updated_at, payload_json
         ) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(recommendation_id) DO UPDATE SET
           updated_at = excluded.updated_at,
           payload_json = excluded.payload_json`,
      )
      .run(
        validated.recommendationId,
        validated.projectId,
        validated.programSlug,
        validated.updatedAt,
        JSON.stringify(validated),
      );
  }

  getHumanReview(recommendationId: string): HumanReview | null {
    const row = this.db
      .query<HumanReviewRow, [string]>(
        "SELECT * FROM human_reviews WHERE recommendation_id = ? LIMIT 1",
      )
      .get(recommendationId);
    return row ? HumanReviewSchema.parse(JSON.parse(row.payload_json)) : null;
  }

  saveDemoRecipe(programSlug: string, projectId: string, recipe: DemoRecipe): void {
    this.db
      .query(
        `INSERT INTO demo_recipes (program_slug, project_id, recipe_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(program_slug, project_id) DO UPDATE SET
           recipe_json = excluded.recipe_json,
           updated_at = excluded.updated_at`,
      )
      .run(programSlug, projectId, JSON.stringify(recipe), new Date().toISOString());
  }

  getDemoRecipe(programSlug: string, projectId: string): DemoRecipe | null {
    const row = this.db
      .query<RecipeRow, [string, string]>(
        "SELECT * FROM demo_recipes WHERE program_slug = ? AND project_id = ? LIMIT 1",
      )
      .get(programSlug, projectId);
    return row ? (JSON.parse(row.recipe_json) as DemoRecipe) : null;
  }

  saveAcpCheckResult(result: StoredAcpCheckResult): void {
    // Validate status/severity/evidence against CheckResultSchema.
    const validated = CheckResultSchema.parse({
      checkId: result.checkId,
      title: result.checkId,
      status: result.status,
      severity: result.severity,
      tier: "acp",
      summary: result.summary,
      ...(result.evidence ? { evidence: result.evidence } : {}),
      durationMs: 0,
    });
    this.db
      .query(
        `INSERT INTO acp_check_results (
           session_id, check_id, status, severity, summary, evidence_json, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(session_id, check_id) DO UPDATE SET
           status = excluded.status,
           severity = excluded.severity,
           summary = excluded.summary,
           evidence_json = excluded.evidence_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        result.sessionId,
        validated.checkId,
        validated.status,
        validated.severity,
        validated.summary,
        validated.evidence ? JSON.stringify(validated.evidence) : null,
        result.updatedAt,
      );
  }

  getAcpCheckResults(sessionId: string): StoredAcpCheckResult[] {
    return this.db
      .query<AcpCheckResultRow, [string]>(
        "SELECT * FROM acp_check_results WHERE session_id = ? ORDER BY check_id ASC",
      )
      .all(sessionId)
      .map((row) => ({
        sessionId: row.session_id,
        checkId: row.check_id,
        status: row.status as CheckStatus,
        severity: row.severity as CheckSeverity,
        summary: row.summary,
        ...(row.evidence_json
          ? { evidence: JSON.parse(row.evidence_json) as CheckEvidence[] }
          : {}),
        updatedAt: row.updated_at,
      }));
  }

  saveAvailableCommands(
    programSlug: string,
    projectId: string,
    commands: AcpAvailableCommand[],
  ): void {
    const validated = z.array(AcpAvailableCommandSchema).parse(commands);
    this.db
      .query(
        `INSERT INTO acp_available_commands (program_slug, project_id, commands_json, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(program_slug, project_id) DO UPDATE SET
           commands_json = excluded.commands_json,
           updated_at = excluded.updated_at`,
      )
      .run(programSlug, projectId, JSON.stringify(validated), new Date().toISOString());
  }

  getAvailableCommands(programSlug: string, projectId: string): AcpAvailableCommand[] {
    const row = this.db
      .query<{ commands_json: string }, [string, string]>(
        "SELECT commands_json FROM acp_available_commands WHERE program_slug = ? AND project_id = ? LIMIT 1",
      )
      .get(programSlug, projectId);
    if (!row) return [];
    const parsed = z.array(AcpAvailableCommandSchema).safeParse(JSON.parse(row.commands_json));
    return parsed.success ? parsed.data : [];
  }

  saveProviderCommands(provider: string, commands: AcpAvailableCommand[]): void {
    const validated = z.array(AcpAvailableCommandSchema).parse(commands);
    this.db
      .query(
        `INSERT INTO acp_provider_commands (provider, commands_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT(provider) DO UPDATE SET
           commands_json = excluded.commands_json,
           updated_at = excluded.updated_at`,
      )
      .run(provider, JSON.stringify(validated), new Date().toISOString());
  }

  getProviderCommands(provider: string): AcpAvailableCommand[] {
    const row = this.db
      .query<{ commands_json: string }, [string]>(
        "SELECT commands_json FROM acp_provider_commands WHERE provider = ? LIMIT 1",
      )
      .get(provider);
    if (!row) return [];
    const parsed = z.array(AcpAvailableCommandSchema).safeParse(JSON.parse(row.commands_json));
    return parsed.success ? parsed.data : [];
  }

  clearProject(
    programSlug: string,
    projectId: string,
  ): { sessions: number; recommendations: number; checks: number; recipes: number } {
    return this.db.transaction(() => {
      this.db
        .query(
          `DELETE FROM acp_transcripts
           WHERE session_id IN (
             SELECT session_id FROM acp_sessions WHERE program_slug = ? AND project_id = ?
           )`,
        )
        .run(programSlug, projectId);
      const checksRes = this.db
        .query(
          `DELETE FROM acp_check_results
           WHERE session_id IN (
             SELECT session_id FROM acp_sessions WHERE program_slug = ? AND project_id = ?
           )`,
        )
        .run(programSlug, projectId);
      const sessionsRes = this.db
        .query("DELETE FROM acp_sessions WHERE program_slug = ? AND project_id = ?")
        .run(programSlug, projectId);
      const recsRes = this.db
        .query("DELETE FROM recommendations WHERE program_slug = ? AND project_id = ?")
        .run(programSlug, projectId);
      const recipesRes = this.db
        .query("DELETE FROM demo_recipes WHERE program_slug = ? AND project_id = ?")
        .run(programSlug, projectId);
      this.db
        .query("DELETE FROM acp_available_commands WHERE program_slug = ? AND project_id = ?")
        .run(programSlug, projectId);

      return {
        sessions: sessionsRes.changes,
        recommendations: recsRes.changes,
        checks: checksRes.changes,
        recipes: recipesRes.changes,
      };
    })();
  }

  clearAll(): { sessions: number; recommendations: number; checks: number; recipes: number } {
    return this.db.transaction(() => {
      this.db.query("DELETE FROM acp_transcripts").run();
      const checksRes = this.db.query("DELETE FROM acp_check_results").run();
      const sessionsRes = this.db.query("DELETE FROM acp_sessions").run();
      const recsRes = this.db.query("DELETE FROM recommendations").run();
      const recipesRes = this.db.query("DELETE FROM demo_recipes").run();
      this.db.query("DELETE FROM acp_available_commands").run();

      return {
        sessions: sessionsRes.changes,
        recommendations: recsRes.changes,
        checks: checksRes.changes,
        recipes: recipesRes.changes,
      };
    })();
  }

  close(): void {
    this.db.close();
  }
}

export function createSqliteAcpStore(dbPath?: string): AcpStore {
  return new SqliteAcpStore(dbPath);
}
