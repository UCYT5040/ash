import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { AuditBundleSchema } from "@ash/shared";
import { getAuditsDbPath } from "../config/paths";
import type { AuditListOptions, AuditRecord, AuditStore } from "./types";

interface AuditRow {
  fingerprint: string;
  program_slug: string;
  project_id: string;
  commit_sha: string;
  ship_version: number;
  ingest_version: number;
  snapshot_version: number;
  audited_at: string;
  audited_by: string;
  is_partial: number;
  bundle_json: string;
  synced_at: string | null;
}

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS audits (
    fingerprint TEXT PRIMARY KEY,
    program_slug TEXT NOT NULL,
    project_id TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    ship_version INTEGER NOT NULL,
    ingest_version INTEGER NOT NULL,
    snapshot_version INTEGER NOT NULL,
    audited_at TEXT NOT NULL,
    audited_by TEXT NOT NULL,
    is_partial INTEGER NOT NULL DEFAULT 0,
    bundle_json TEXT NOT NULL,
    synced_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE INDEX IF NOT EXISTS idx_audits_project_time
    ON audits (program_slug, project_id, audited_at DESC);

  CREATE INDEX IF NOT EXISTS idx_audits_commit
    ON audits (program_slug, project_id, commit_sha);
`;

function rowToRecord(row: AuditRow): AuditRecord {
  const bundle = AuditBundleSchema.parse(JSON.parse(row.bundle_json));
  return {
    fingerprint: row.fingerprint,
    programSlug: row.program_slug,
    projectId: row.project_id,
    commitSha: row.commit_sha,
    shipVersion: row.ship_version,
    ingestVersion: row.ingest_version,
    snapshotVersion: row.snapshot_version,
    auditedAt: row.audited_at,
    auditedBy: row.audited_by,
    isPartial: row.is_partial !== 0,
    bundle,
    syncedAt: row.synced_at,
  };
}

export class SqliteAuditStore implements AuditStore {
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

  getByFingerprint(fingerprint: string): AuditRecord | null {
    const stmt = this.db.query<AuditRow, [string]>(
      "SELECT * FROM audits WHERE fingerprint = ? LIMIT 1",
    );
    const row = stmt.get(fingerprint);
    return row ? rowToRecord(row) : null;
  }

  getLatest(
    programSlug: string,
    projectId: string,
    options: { includePartial?: boolean } = {},
  ): AuditRecord | null {
    const includePartial = options.includePartial ?? false;
    const sql = includePartial
      ? `SELECT * FROM audits
         WHERE program_slug = ? AND project_id = ?
         ORDER BY audited_at DESC, rowid DESC
         LIMIT 1`
      : `SELECT * FROM audits
         WHERE program_slug = ? AND project_id = ? AND is_partial = 0
         ORDER BY audited_at DESC, rowid DESC
         LIMIT 1`;
    const row = this.db.query<AuditRow, [string, string]>(sql).get(programSlug, projectId);
    return row ? rowToRecord(row) : null;
  }

  list(options: AuditListOptions = {}): AuditRecord[] {
    const clauses: string[] = [];
    const params: (string | number)[] = [];

    if (options.programSlug) {
      clauses.push("program_slug = ?");
      params.push(options.programSlug);
    }
    if (options.projectId) {
      clauses.push("project_id = ?");
      params.push(options.projectId);
    }
    if (!options.includePartial) {
      clauses.push("is_partial = 0");
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    const limit = options.limit !== undefined ? Math.max(1, Math.floor(options.limit)) : 50;
    params.push(limit);

    const rows = this.db
      .query<AuditRow, (string | number)[]>(
        `SELECT * FROM audits ${where} ORDER BY audited_at DESC, rowid DESC LIMIT ?`,
      )
      .all(...params);
    return rows.map(rowToRecord);
  }

  save(record: AuditRecord): void {
    const validatedBundle = AuditBundleSchema.parse(record.bundle);
    const stmt = this.db.query(
      `INSERT INTO audits (
         fingerprint,
         program_slug,
         project_id,
         commit_sha,
         ship_version,
         ingest_version,
         snapshot_version,
         audited_at,
         audited_by,
         is_partial,
         bundle_json,
         synced_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(fingerprint) DO UPDATE SET
         commit_sha = excluded.commit_sha,
         ship_version = excluded.ship_version,
         ingest_version = excluded.ingest_version,
         snapshot_version = excluded.snapshot_version,
         audited_at = excluded.audited_at,
         audited_by = excluded.audited_by,
         is_partial = excluded.is_partial,
         bundle_json = excluded.bundle_json,
         synced_at = excluded.synced_at`,
    );

    stmt.run(
      record.fingerprint,
      record.programSlug,
      record.projectId,
      record.commitSha,
      record.shipVersion,
      record.ingestVersion,
      record.snapshotVersion,
      record.auditedAt,
      record.auditedBy,
      record.isPartial ? 1 : 0,
      JSON.stringify(validatedBundle),
      record.syncedAt,
    );
  }

  markSynced(fingerprint: string, syncedAt: string = new Date().toISOString()): void {
    this.db
      .query("UPDATE audits SET synced_at = ? WHERE fingerprint = ?")
      .run(syncedAt, fingerprint);
  }

  deleteForProject(programSlug: string, projectId: string): number {
    const res = this.db
      .query("DELETE FROM audits WHERE program_slug = ? AND project_id = ?")
      .run(programSlug, projectId);
    return res.changes;
  }

  clearAll(): number {
    const res = this.db.query("DELETE FROM audits").run();
    return res.changes;
  }

  close(): void {
    this.db.close();
  }
}

export function createSqliteAuditStore(dbPath?: string): AuditStore {
  return new SqliteAuditStore(dbPath);
}
