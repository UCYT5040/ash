import type { Database } from 'bun:sqlite';

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS reviewer_tokens (
    token_id TEXT PRIMARY KEY,
    reviewer_id TEXT NOT NULL,
    label TEXT,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_reviewer_tokens_reviewer
    ON reviewer_tokens (reviewer_id);

  CREATE TABLE IF NOT EXISTS daemons (
    daemon_id TEXT PRIMARY KEY,
    reviewer_id TEXT NOT NULL,
    version TEXT NOT NULL,
    platform TEXT NOT NULL,
    sandbox_mode TEXT NOT NULL,
    programs_json TEXT NOT NULL,
    registered_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS daemon_leases (
    program_slug TEXT NOT NULL,
    project_id TEXT NOT NULL,
    daemon_id TEXT NOT NULL,
    reviewer_id TEXT NOT NULL,
    status TEXT NOT NULL,
    acquired_at TEXT NOT NULL,
    heartbeat_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    transferred_from_daemon_id TEXT,
    transferred_from_reviewer_id TEXT,
    reason TEXT,
    PRIMARY KEY (program_slug, project_id)
  );

  CREATE TABLE IF NOT EXISTS reviewer_claims (
    program_slug TEXT NOT NULL,
    project_id TEXT NOT NULL,
    reviewer_id TEXT NOT NULL,
    claimed_at TEXT NOT NULL,
    expires_at TEXT,
    ari_synced INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    PRIMARY KEY (program_slug, project_id)
  );

  CREATE TABLE IF NOT EXISTS audits (
    fingerprint TEXT PRIMARY KEY,
    program_slug TEXT NOT NULL,
    project_id TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    is_partial INTEGER NOT NULL DEFAULT 0,
    audited_at TEXT NOT NULL,
    audited_by TEXT NOT NULL,
    bundle_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audits_project
    ON audits (program_slug, project_id, audited_at);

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
    ON acp_sessions (program_slug, project_id, updated_at);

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
    program_slug TEXT NOT NULL,
    project_id TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    session_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_recommendations_project
    ON recommendations (program_slug, project_id, created_at);

  CREATE TABLE IF NOT EXISTS human_reviews (
    recommendation_id TEXT PRIMARY KEY,
    program_slug TEXT NOT NULL,
    project_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    payload_json TEXT NOT NULL
  );
`;

export function ensureSchema(sqlite: Database): void {
	sqlite.exec('PRAGMA journal_mode = WAL;');
	sqlite.exec('PRAGMA busy_timeout = 5000;');
	sqlite.exec(SCHEMA_SQL);
}
