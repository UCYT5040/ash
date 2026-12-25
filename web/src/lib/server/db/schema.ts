import { index, integer, primaryKey, sqliteTable, text } from 'drizzle-orm/sqlite-core';

// Per-reviewer bearer tokens (SHA-256 hash stored; plaintext shown only once at creation).
export const reviewerTokens = sqliteTable(
	'reviewer_tokens',
	{
		tokenId: text('token_id').primaryKey(),
		reviewerId: text('reviewer_id').notNull(),
		label: text('label'),
		tokenHash: text('token_hash').notNull().unique(),
		createdAt: text('created_at').notNull(),
		lastUsedAt: text('last_used_at'),
		revokedAt: text('revoked_at')
	},
	(table) => [index('idx_reviewer_tokens_reviewer').on(table.reviewerId)]
);

export const daemons = sqliteTable('daemons', {
	daemonId: text('daemon_id').primaryKey(),
	reviewerId: text('reviewer_id').notNull(),
	version: text('version').notNull(),
	platform: text('platform').notNull(),
	sandboxMode: text('sandbox_mode').notNull(),
	programsJson: text('programs_json').notNull(),
	registeredAt: text('registered_at').notNull(),
	lastSeenAt: text('last_seen_at').notNull()
});

// Prevents two daemons from triaging/auditing the same project concurrently.
export const daemonLeases = sqliteTable(
	'daemon_leases',
	{
		programSlug: text('program_slug').notNull(),
		projectId: text('project_id').notNull(),
		daemonId: text('daemon_id').notNull(),
		reviewerId: text('reviewer_id').notNull(),
		status: text('status').notNull(),
		acquiredAt: text('acquired_at').notNull(),
		heartbeatAt: text('heartbeat_at').notNull(),
		expiresAt: text('expires_at').notNull(),
		transferredFromDaemonId: text('transferred_from_daemon_id'),
		transferredFromReviewerId: text('transferred_from_reviewer_id'),
		reason: text('reason')
	},
	(table) => [primaryKey({ columns: [table.programSlug, table.projectId] })]
);

// Decoupled layer tracking which reviewer actively has a project open in the dashboard.
export const reviewerClaims = sqliteTable(
	'reviewer_claims',
	{
		programSlug: text('program_slug').notNull(),
		projectId: text('project_id').notNull(),
		reviewerId: text('reviewer_id').notNull(),
		claimedAt: text('claimed_at').notNull(),
		expiresAt: text('expires_at'),
		ariSynced: integer('ari_synced', { mode: 'boolean' }).notNull().default(false),
		note: text('note')
	},
	(table) => [primaryKey({ columns: [table.programSlug, table.projectId] })]
);

export const audits = sqliteTable(
	'audits',
	{
		fingerprint: text('fingerprint').primaryKey(),
		programSlug: text('program_slug').notNull(),
		projectId: text('project_id').notNull(),
		commitSha: text('commit_sha').notNull(),
		isPartial: integer('is_partial', { mode: 'boolean' }).notNull().default(false),
		auditedAt: text('audited_at').notNull(),
		auditedBy: text('audited_by').notNull(),
		bundleJson: text('bundle_json').notNull()
	},
	(table) => [
		index('idx_audits_project').on(table.programSlug, table.projectId, table.auditedAt)
	]
);

export const acpSessions = sqliteTable(
	'acp_sessions',
	{
		sessionId: text('session_id').primaryKey(),
		acpSessionId: text('acp_session_id'),
		programSlug: text('program_slug').notNull(),
		projectId: text('project_id').notNull(),
		ownerReviewerId: text('owner_reviewer_id').notNull(),
		ownerDaemonId: text('owner_daemon_id').notNull(),
		handedOffFromSessionId: text('handed_off_from_session_id'),
		status: text('status').notNull(),
		lastCommitSha: text('last_commit_sha'),
		createdAt: text('created_at').notNull(),
		updatedAt: text('updated_at').notNull()
	},
	(table) => [
		index('idx_acp_sessions_project').on(table.programSlug, table.projectId, table.updatedAt)
	]
);

export const acpTranscripts = sqliteTable(
	'acp_transcripts',
	{
		sessionId: text('session_id').notNull(),
		seq: integer('seq').notNull(),
		at: text('at').notNull(),
		kind: text('kind').notNull(),
		content: text('content').notNull(),
		metadataJson: text('metadata_json')
	},
	(table) => [primaryKey({ columns: [table.sessionId, table.seq] })]
);

export const recommendations = sqliteTable(
	'recommendations',
	{
		recommendationId: text('recommendation_id').primaryKey(),
		programSlug: text('program_slug').notNull(),
		projectId: text('project_id').notNull(),
		commitSha: text('commit_sha').notNull(),
		sessionId: text('session_id').notNull(),
		createdAt: text('created_at').notNull(),
		payloadJson: text('payload_json').notNull()
	},
	(table) => [
		index('idx_recommendations_project').on(table.programSlug, table.projectId, table.createdAt)
	]
);

export const humanReviews = sqliteTable('human_reviews', {
	recommendationId: text('recommendation_id').primaryKey(),
	programSlug: text('program_slug').notNull(),
	projectId: text('project_id').notNull(),
	updatedAt: text('updated_at').notNull(),
	payloadJson: text('payload_json').notNull()
});

export const reviewFeedback = sqliteTable(
	'review_feedback',
	{
		programSlug: text('program_slug').notNull(),
		projectId: text('project_id').notNull(),
		reviewerId: text('reviewer_id').notNull(),
		payloadJson: text('payload_json').notNull(),
		updatedAt: text('updated_at').notNull()
	},
	(table) => [primaryKey({ columns: [table.programSlug, table.projectId, table.reviewerId] })]
);

export const reviewerPreferences = sqliteTable('reviewer_preferences', {
	reviewerId: text('reviewer_id').primaryKey(),
	payloadJson: text('payload_json').notNull(),
	updatedAt: text('updated_at').notNull()
});

export const reviewerStyleProfiles = sqliteTable('reviewer_style_profiles', {
	reviewerId: text('reviewer_id').primaryKey(),
	payloadJson: text('payload_json').notNull(),
	updatedAt: text('updated_at').notNull()
});

export const programReviewGuides = sqliteTable('program_review_guides', {
	programSlug: text('program_slug').primaryKey(),
	content: text('content').notNull(),
	updatedAt: text('updated_at').notNull(),
	updatedBy: text('updated_by')
});

export const reviewEditLogs = sqliteTable(
	'review_edit_logs',
	{
		editId: text('edit_id').primaryKey(),
		programSlug: text('program_slug').notNull(),
		projectId: text('project_id').notNull(),
		projectTitle: text('project_title'),
		recommendationId: text('recommendation_id').notNull(),
		reviewerId: text('reviewer_id').notNull(),
		baselineSource: text('baseline_source').notNull(),
		beforeJson: text('before_json').notNull(),
		afterJson: text('after_json').notNull(),
		changedFieldsJson: text('changed_fields_json').notNull(),
		editCount: integer('edit_count').notNull(),
		firstEditedAt: text('first_edited_at').notNull(),
		lastEditedAt: text('last_edited_at').notNull(),
		analyzedAt: text('analyzed_at')
	},
	(table) => [
		index('idx_review_edit_logs_reviewer').on(table.reviewerId, table.lastEditedAt),
		index('idx_review_edit_logs_group').on(
			table.programSlug,
			table.projectId,
			table.reviewerId,
			table.recommendationId
		)
	]
);

export const activityLogs = sqliteTable(
	'activity_logs',
	{
		logId: text('log_id').primaryKey(),
		reviewerId: text('reviewer_id').notNull(),
		action: text('action').notNull(),
		targetType: text('target_type').notNull(),
		targetId: text('target_id').notNull(),
		programSlug: text('program_slug'),
		projectId: text('project_id'),
		detailsJson: text('details_json'),
		createdAt: text('created_at').notNull()
	},
	(table) => [index('idx_activity_logs_created').on(table.createdAt)]
);

export const globalCheckReports = sqliteTable(
	'global_check_reports',
	{
		reportId: text('report_id').primaryKey(),
		programSlug: text('program_slug').notNull(),
		projectId: text('project_id').notNull(),
		sessionId: text('session_id'),
		reportedByReviewerId: text('reported_by_reviewer_id').notNull(),
		title: text('title').notNull(),
		category: text('category').notNull(),
		trigger: text('trigger').notNull(),
		suggestedCheckId: text('suggested_check_id'),
		description: text('description').notNull(),
		evidence: text('evidence'),
		status: text('status').notNull(),
		resolutionNote: text('resolution_note'),
		resolvedByReviewerId: text('resolved_by_reviewer_id'),
		resolvedAt: text('resolved_at'),
		createdAt: text('created_at').notNull(),
		updatedAt: text('updated_at').notNull()
	},
	(table) => [index('idx_global_check_reports_status').on(table.status, table.createdAt)]
);

export const reviewerComments = sqliteTable(
	'reviewer_comments',
	{
		commentId: text('comment_id').primaryKey(),
		programSlug: text('program_slug').notNull(),
		projectId: text('project_id').notNull(),
		authorReviewerId: text('author_reviewer_id').notNull(),
		body: text('body').notNull(),
		createdAt: text('created_at').notNull(),
		updatedAt: text('updated_at').notNull()
	},
	(table) => [
		index('idx_reviewer_comments_project').on(table.programSlug, table.projectId, table.createdAt)
	]
);

export const programNames = sqliteTable('program_names', {
	programId: text('program_id').primaryKey(),
	name: text('name').notNull(),
	updatedAt: text('updated_at').notNull()
});

export const userDaemonLinks = sqliteTable(
	'user_daemon_links',
	{
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		daemonId: text('daemon_id').notNull(),
		daemonUrl: text('daemon_url').notNull(),
		daemonToken: text('daemon_token').notNull(),
		updatedAt: text('updated_at').notNull()
	},
	(table) => [
		primaryKey({ columns: [table.userId, table.daemonId] }),
		index('idx_user_daemon_links_user').on(table.userId)
	]
);

export const daemonOnboardingDrafts = sqliteTable(
	'daemon_onboarding_drafts',
	{
		draftId: text('draft_id').primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		reviewerId: text('reviewer_id').notNull(),
		reviewerTokenId: text('reviewer_token_id').notNull(),
		daemonId: text('daemon_id'),
		daemonUrl: text('daemon_url').notNull(),
		daemonToken: text('daemon_token'),
		pairingPayload: text('pairing_payload'),
		status: text('status').notNull(),
		stepsJson: text('steps_json').notNull(),
		createdAt: text('created_at').notNull(),
		updatedAt: text('updated_at').notNull()
	},
	(table) => [index('idx_onboarding_drafts_user').on(table.userId, table.status)]
);

// --- Better Auth tables ------------------------------------------------------

export const user = sqliteTable('user', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	email: text('email').notNull().unique(),
	emailVerified: integer('email_verified', { mode: 'boolean' }).notNull().default(false),
	image: text('image'),
	slackId: text('slack_id'),
	createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull()
});

export const session = sqliteTable(
	'session',
	{
		id: text('id').primaryKey(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		token: text('token').notNull().unique(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull(),
		ipAddress: text('ip_address'),
		userAgent: text('user_agent'),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' })
	},
	(table) => [index('idx_session_user_id').on(table.userId)]
);

export const account = sqliteTable(
	'account',
	{
		id: text('id').primaryKey(),
		accountId: text('account_id').notNull(),
		providerId: text('provider_id').notNull(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		accessToken: text('access_token'),
		refreshToken: text('refresh_token'),
		idToken: text('id_token'),
		accessTokenExpiresAt: integer('access_token_expires_at', { mode: 'timestamp_ms' }),
		refreshTokenExpiresAt: integer('refresh_token_expires_at', { mode: 'timestamp_ms' }),
		scope: text('scope'),
		password: text('password'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [index('idx_account_user_id').on(table.userId)]
);

export const verification = sqliteTable(
	'verification',
	{
		id: text('id').primaryKey(),
		identifier: text('identifier').notNull(),
		value: text('value').notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' }).notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' }).notNull()
	},
	(table) => [index('idx_verification_identifier').on(table.identifier)]
);
