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

  CREATE TABLE IF NOT EXISTS review_feedback (
    program_slug TEXT NOT NULL,
    project_id TEXT NOT NULL,
    reviewer_id TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (program_slug, project_id, reviewer_id)
  );

  CREATE TABLE IF NOT EXISTS reviewer_preferences (
    reviewer_id TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS reviewer_style_profiles (
    reviewer_id TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS program_review_guides (
    program_slug TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT
  );

  CREATE TABLE IF NOT EXISTS review_edit_logs (
    edit_id TEXT PRIMARY KEY,
    program_slug TEXT NOT NULL,
    project_id TEXT NOT NULL,
    project_title TEXT,
    recommendation_id TEXT NOT NULL,
    reviewer_id TEXT NOT NULL,
    baseline_source TEXT NOT NULL,
    before_json TEXT NOT NULL,
    after_json TEXT NOT NULL,
    changed_fields_json TEXT NOT NULL,
    edit_count INTEGER NOT NULL,
    first_edited_at TEXT NOT NULL,
    last_edited_at TEXT NOT NULL,
    analyzed_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_review_edit_logs_reviewer
    ON review_edit_logs (reviewer_id, last_edited_at);
  CREATE INDEX IF NOT EXISTS idx_review_edit_logs_group
    ON review_edit_logs (program_slug, project_id, reviewer_id, recommendation_id);

  CREATE TABLE IF NOT EXISTS activity_logs (
    log_id TEXT PRIMARY KEY,
    reviewer_id TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    program_slug TEXT,
    project_id TEXT,
    details_json TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_activity_logs_created
    ON activity_logs (created_at);

  CREATE TABLE IF NOT EXISTS global_check_reports (
    report_id TEXT PRIMARY KEY,
    program_slug TEXT NOT NULL,
    project_id TEXT NOT NULL,
    session_id TEXT,
    reported_by_reviewer_id TEXT NOT NULL,
    title TEXT NOT NULL,
    category TEXT NOT NULL,
    trigger TEXT NOT NULL,
    suggested_check_id TEXT,
    description TEXT NOT NULL,
    evidence TEXT,
    status TEXT NOT NULL,
    resolution_note TEXT,
    resolved_by_reviewer_id TEXT,
    resolved_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_global_check_reports_status
    ON global_check_reports (status, created_at);

  CREATE TABLE IF NOT EXISTS reviewer_comments (
    comment_id TEXT PRIMARY KEY,
    program_slug TEXT NOT NULL,
    project_id TEXT NOT NULL,
    author_reviewer_id TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_reviewer_comments_project
    ON reviewer_comments (program_slug, project_id, created_at);

  CREATE TABLE IF NOT EXISTS program_names (
    program_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_daemon_links (
    user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    daemon_id TEXT NOT NULL,
    daemon_url TEXT NOT NULL,
    daemon_token TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, daemon_id)
  );
  CREATE INDEX IF NOT EXISTS idx_user_daemon_links_user
    ON user_daemon_links (user_id);

  CREATE TABLE IF NOT EXISTS daemon_onboarding_drafts (
    draft_id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    reviewer_id TEXT NOT NULL,
    reviewer_token_id TEXT NOT NULL,
    daemon_id TEXT,
    daemon_url TEXT NOT NULL,
    daemon_token TEXT,
    pairing_payload TEXT,
    status TEXT NOT NULL,
    steps_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_onboarding_drafts_user
    ON daemon_onboarding_drafts (user_id, status);

  CREATE TABLE IF NOT EXISTS user (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    email_verified INTEGER NOT NULL DEFAULT 0,
    image TEXT,
    slack_id TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS session (
    id TEXT PRIMARY KEY,
    expires_at INTEGER NOT NULL,
    token TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    ip_address TEXT,
    user_agent TEXT,
    user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_session_user_id ON session (user_id);

  CREATE TABLE IF NOT EXISTS account (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    provider_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
    access_token TEXT,
    refresh_token TEXT,
    id_token TEXT,
    access_token_expires_at INTEGER,
    refresh_token_expires_at INTEGER,
    scope TEXT,
    password TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_account_user_id ON account (user_id);

  CREATE TABLE IF NOT EXISTS verification (
    id TEXT PRIMARY KEY,
    identifier TEXT NOT NULL,
    value TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_verification_identifier ON verification (identifier);
`;

export function ensureSchema(sqlite: Database): void {
	sqlite.run('PRAGMA journal_mode = WAL;');
	sqlite.run('PRAGMA busy_timeout = 5000;');
	sqlite.run(SCHEMA_SQL);
}
