import { randomBytes, randomUUID } from 'node:crypto';
import { DaemonPairingPayloadSchema, DEFAULT_DAEMON_PORT } from '@ash/shared';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { logActivity } from './activity';
import { issueReviewerToken, revokeReviewerToken } from './auth';
import type { CoordinatorDb } from './db';
import {
	daemonLeases,
	daemonOnboardingDrafts,
	daemons,
	programNames,
	user,
	userDaemonLinks
} from './db/schema';

export const DEFAULT_LOCAL_DAEMON_URL = `http://127.0.0.1:${DEFAULT_DAEMON_PORT}`;
export const ONLINE_THRESHOLD_MS = 90_000;

export const onboardingStepIdSchema = z.enum(['pair', 'ari', 'acp', 'decisions', 'runner']);
export type OnboardingStepId = z.infer<typeof onboardingStepIdSchema>;

export const onboardingDraftStatusSchema = z.enum(['in_progress', 'submitted', 'canceled']);
export type OnboardingDraftStatus = z.infer<typeof onboardingDraftStatusSchema>;

export const OnboardingStepsStateSchema = z.object({
	pair: z.object({
		completed: z.boolean(),
		platform: z.string().optional(),
		version: z.string().optional()
	}),
	ari: z.object({
		completed: z.boolean(),
		cookieConfigured: z.boolean(),
		ariBaseUrl: z.string().optional(),
		enrolledPrograms: z.array(z.string()),
		defaultProgram: z.string().optional(),
		backgroundTriageConcurrency: z.number().int().min(0).max(8)
	}),
	acp: z.object({
		completed: z.boolean(),
		provider: z.string().optional(),
		model: z.string().optional()
	}),
	decisions: z.object({
		completed: z.boolean(),
		mode: z.enum(['unset', 'disabled', 'jev', 'gemini']),
		endpoint: z.string().optional(),
		model: z.string().optional()
	}),
	runner: z.object({
		completed: z.boolean(),
		backend: z.string().optional(),
		browser: z.string().optional(),
		bottleName: z.string().optional()
	})
});
export type OnboardingStepsState = z.infer<typeof OnboardingStepsStateSchema>;

export interface OnboardingDraftView {
	draftId: string;
	userId: string;
	reviewerId: string;
	reviewerTokenId: string;
	daemonId: string | null;
	daemonUrl: string;
	daemonToken: string | null;
	pairingPayload: string | null;
	status: OnboardingDraftStatus;
	steps: OnboardingStepsState;
	canSubmit: boolean;
	createdAt: string;
	updatedAt: string;
}

export interface DaemonProgramEntry {
	id: string;
	name: string;
}

export interface DaemonDirectoryItem {
	daemonId: string;
	reviewerId: string;
	ownerName: string;
	ownerEmail: string | null;
	isMine: boolean;
	online: boolean;
	platform: string;
	version: string;
	sandboxMode: string;
	programs: string[];
	programEntries: DaemonProgramEntry[];
	registeredAt: string;
	lastSeenAt: string;
}

export interface UserDaemonLink {
	userId: string;
	daemonId: string;
	daemonUrl: string;
	daemonToken: string;
	updatedAt: string;
}

export function upsertUserDaemonLink(
	db: CoordinatorDb,
	input: { userId: string; daemonId: string; daemonUrl: string; daemonToken: string },
	now: Date = new Date()
): { ok: true; link: UserDaemonLink } | { ok: false; error: string } {
	const daemonId = input.daemonId.trim();
	const daemonToken = input.daemonToken.trim();
	const normalizedUrl = isLoopbackHttpUrl(input.daemonUrl);
	if (!daemonId) return { ok: false, error: 'Daemon ID is required.' };
	if (!daemonToken) return { ok: false, error: 'Daemon bearer token is required.' };
	if (!normalizedUrl) {
		return { ok: false, error: 'Daemon URL must be a loopback http://127.0.0.1 or localhost URL.' };
	}

	const updatedAt = now.toISOString();
	db.insert(userDaemonLinks)
		.values({
			userId: input.userId,
			daemonId,
			daemonUrl: normalizedUrl,
			daemonToken,
			updatedAt
		})
		.onConflictDoUpdate({
			target: [userDaemonLinks.userId, userDaemonLinks.daemonId],
			set: { daemonUrl: normalizedUrl, daemonToken, updatedAt }
		})
		.run();

	return {
		ok: true,
		link: {
			userId: input.userId,
			daemonId,
			daemonUrl: normalizedUrl,
			daemonToken,
			updatedAt
		}
	};
}

export function listUserDaemonLinks(db: CoordinatorDb, userId: string): UserDaemonLink[] {
	return db
		.select()
		.from(userDaemonLinks)
		.where(eq(userDaemonLinks.userId, userId))
		.orderBy(desc(userDaemonLinks.updatedAt))
		.all();
}

export function upsertProgramNames(
	db: CoordinatorDb,
	names: Record<string, string>,
	now: Date = new Date()
): void {
	const nowIso = now.toISOString();
	for (const [rawId, rawName] of Object.entries(names)) {
		const programId = rawId.trim();
		const name = rawName.trim();
		if (!programId || !name) continue;
		db.insert(programNames)
			.values({ programId, name, updatedAt: nowIso })
			.onConflictDoUpdate({
				target: programNames.programId,
				set: { name, updatedAt: nowIso }
			})
			.run();
	}
}

export function createInitialStepsState(): OnboardingStepsState {
	return {
		pair: { completed: false },
		ari: {
			completed: false,
			cookieConfigured: false,
			enrolledPrograms: [],
			backgroundTriageConcurrency: 0
		},
		acp: { completed: false },
		decisions: { completed: false, mode: 'unset' },
		runner: { completed: false }
	};
}

export function canSubmitDraft(steps: OnboardingStepsState): boolean {
	return Boolean(steps.pair.completed && steps.ari.completed && steps.acp.completed);
}

export function missingRequiredStepLabels(steps: OnboardingStepsState): string[] {
	const missing: string[] = [];
	if (!steps.pair.completed) missing.push('Pair Daemon');
	if (!steps.ari.completed) missing.push('Ari & Programs');
	if (!steps.acp.completed) missing.push('ACP Agent');
	return missing;
}

export function countCompletedSteps(steps: OnboardingStepsState): number {
	return [
		steps.pair.completed,
		steps.ari.completed,
		steps.acp.completed,
		steps.decisions.completed,
		steps.runner.completed
	].filter(Boolean).length;
}

function parseSteps(raw: string): OnboardingStepsState {
	try {
		const parsed = OnboardingStepsStateSchema.safeParse(JSON.parse(raw));
		if (parsed.success) return parsed.data;
	} catch {
		// fall back to fresh state
	}
	return createInitialStepsState();
}

function rowToDraftView(row: typeof daemonOnboardingDrafts.$inferSelect): OnboardingDraftView {
	const steps = parseSteps(row.stepsJson);
	const statusParsed = onboardingDraftStatusSchema.safeParse(row.status);
	return {
		draftId: row.draftId,
		userId: row.userId,
		reviewerId: row.reviewerId,
		reviewerTokenId: row.reviewerTokenId,
		daemonId: row.daemonId,
		daemonUrl: row.daemonUrl,
		daemonToken: row.daemonToken,
		pairingPayload: row.pairingPayload,
		status: statusParsed.success ? statusParsed.data : 'in_progress',
		steps,
		canSubmit: canSubmitDraft(steps),
		createdAt: row.createdAt,
		updatedAt: row.updatedAt
	};
}

function isLoopbackHttpUrl(rawUrl: string): string | null {
	try {
		const parsed = new URL(rawUrl.trim());
		if (parsed.protocol !== 'http:') return null;
		const host = parsed.hostname.toLowerCase();
		if (host !== '127.0.0.1' && host !== 'localhost' && host !== '[::1]') return null;
		return parsed.origin;
	} catch {
		return null;
	}
}

export interface CreateOnboardingDraftInput {
	userId: string;
	reviewerId: string;
	webOrigin: string;
	coordinatorUrl: string;
}

export function createOnboardingDraft(
	db: CoordinatorDb,
	input: CreateOnboardingDraftInput,
	now: Date = new Date()
): OnboardingDraftView {
	const nowIso = now.toISOString();
	const draftId = randomUUID();
	const issued = issueReviewerToken(db, input.reviewerId, 'Daemon onboarding', now);
	const daemonToken = `ash_dm_${randomBytes(24).toString('base64url')}`;

	const payloadObj = DaemonPairingPayloadSchema.parse({
		daemonToken,
		coordinatorUrl: input.coordinatorUrl,
		coordinatorToken: issued.token,
		reviewerId: input.reviewerId,
		webOrigin: input.webOrigin
	});
	const pairingPayload = Buffer.from(JSON.stringify(payloadObj), 'utf8').toString('base64url');
	const steps = createInitialStepsState();

	db.insert(daemonOnboardingDrafts)
		.values({
			draftId,
			userId: input.userId,
			reviewerId: input.reviewerId,
			reviewerTokenId: issued.tokenId,
			daemonId: null,
			daemonUrl: DEFAULT_LOCAL_DAEMON_URL,
			daemonToken,
			pairingPayload,
			status: 'in_progress',
			stepsJson: JSON.stringify(steps),
			createdAt: nowIso,
			updatedAt: nowIso
		})
		.run();

	return {
		draftId,
		userId: input.userId,
		reviewerId: input.reviewerId,
		reviewerTokenId: issued.tokenId,
		daemonId: null,
		daemonUrl: DEFAULT_LOCAL_DAEMON_URL,
		daemonToken,
		pairingPayload,
		status: 'in_progress',
		steps,
		canSubmit: false,
		createdAt: nowIso,
		updatedAt: nowIso
	};
}

export function getOwnedDraft(
	db: CoordinatorDb,
	draftId: string,
	userId: string
): OnboardingDraftView | null {
	const row = db
		.select()
		.from(daemonOnboardingDrafts)
		.where(
			and(eq(daemonOnboardingDrafts.draftId, draftId), eq(daemonOnboardingDrafts.userId, userId))
		)
		.get();
	return row ? rowToDraftView(row) : null;
}

export interface PreconfiguredCliSummary {
	ariCookieConfigured?: boolean;
	ariBaseUrl?: string;
	enrolledPrograms?: string[];
	defaultProgram?: string;
	backgroundTriageConcurrency?: number;
	acpProvider?: string;
	acpModel?: string;
	decisionsProvider?: 'jev' | 'gemini';
	decisionsEndpoint?: string;
	decisionsModel?: string;
	runnerConfigured?: boolean;
	runnerBackend?: string;
	runnerBrowser?: string;
	runnerBottleName?: string;
}

export interface CompletePairStepInput {
	daemonId: string;
	daemonUrl: string;
	platform?: string;
	version?: string;
	preconfigured?: PreconfiguredCliSummary;
}

export type DraftActionResult =
	| { ok: true; draft: OnboardingDraftView }
	| { ok: false; error: string };

export function completePairStep(
	db: CoordinatorDb,
	draftId: string,
	userId: string,
	input: CompletePairStepInput,
	now: Date = new Date()
): DraftActionResult {
	const draft = getOwnedDraft(db, draftId, userId);
	if (!draft || draft.status !== 'in_progress') {
		return { ok: false, error: 'Onboarding session not found or already closed.' };
	}

	const trimmedDaemonId = input.daemonId.trim();
	if (!trimmedDaemonId) {
		return { ok: false, error: 'Daemon ID is required.' };
	}

	const normalizedUrl = isLoopbackHttpUrl(input.daemonUrl);
	if (!normalizedUrl) {
		return { ok: false, error: 'Daemon URL must be a loopback http://127.0.0.1 or localhost URL.' };
	}

	const daemonRow = db
		.select()
		.from(daemons)
		.where(and(eq(daemons.daemonId, trimmedDaemonId), eq(daemons.reviewerId, draft.reviewerId)))
		.get();
	if (!daemonRow) {
		return {
			ok: false,
			error:
				'Daemon has not registered with the coordinator yet. Run the pairing command and wait for Coordinator Connected.'
		};
	}

	const nextSteps: OnboardingStepsState = structuredClone(draft.steps);
	nextSteps.pair = {
		completed: true,
		platform: input.platform?.trim() || daemonRow.platform,
		version: input.version?.trim() || daemonRow.version
	};

	const pre = input.preconfigured;
	if (pre) {
		if (pre.ariCookieConfigured) {
			nextSteps.ari.cookieConfigured = true;
			if (pre.ariBaseUrl?.trim()) nextSteps.ari.ariBaseUrl = pre.ariBaseUrl.trim();
			const enrolled = [
				...new Set((pre.enrolledPrograms ?? []).map((p) => p.trim()).filter(Boolean))
			];
			if (enrolled.length > 0) {
				nextSteps.ari.enrolledPrograms = enrolled;
				nextSteps.ari.completed = true;
			}
			if (pre.defaultProgram?.trim()) {
				nextSteps.ari.defaultProgram = pre.defaultProgram.trim();
			}
			if (typeof pre.backgroundTriageConcurrency === 'number') {
				nextSteps.ari.backgroundTriageConcurrency = Math.min(
					8,
					Math.max(0, Math.round(pre.backgroundTriageConcurrency))
				);
			}
		}

		if (pre.acpProvider?.trim() && pre.acpModel?.trim()) {
			nextSteps.acp = {
				completed: true,
				provider: pre.acpProvider.trim(),
				model: pre.acpModel.trim()
			};
		}

		if (pre.decisionsProvider === 'jev' || pre.decisionsProvider === 'gemini') {
			nextSteps.decisions = {
				completed: true,
				mode: pre.decisionsProvider,
				...(pre.decisionsEndpoint?.trim() ? { endpoint: pre.decisionsEndpoint.trim() } : {}),
				...(pre.decisionsModel?.trim() ? { model: pre.decisionsModel.trim() } : {})
			};
		}

		if (pre.runnerConfigured) {
			nextSteps.runner = {
				completed: true,
				...(pre.runnerBackend?.trim() ? { backend: pre.runnerBackend.trim() } : {}),
				...(pre.runnerBrowser?.trim() ? { browser: pre.runnerBrowser.trim() } : {}),
				...(pre.runnerBottleName?.trim() ? { bottleName: pre.runnerBottleName.trim() } : {})
			};
		}
	}

	const nowIso = now.toISOString();
	db.update(daemonOnboardingDrafts)
		.set({
			daemonId: trimmedDaemonId,
			daemonUrl: normalizedUrl,
			pairingPayload: null,
			stepsJson: JSON.stringify(nextSteps),
			updatedAt: nowIso
		})
		.where(eq(daemonOnboardingDrafts.draftId, draftId))
		.run();

	return {
		ok: true,
		draft: {
			...draft,
			daemonId: trimmedDaemonId,
			daemonUrl: normalizedUrl,
			pairingPayload: null,
			steps: nextSteps,
			canSubmit: canSubmitDraft(nextSteps),
			updatedAt: nowIso
		}
	};
}

export function updateDraftStep(
	db: CoordinatorDb,
	draftId: string,
	userId: string,
	updater: (current: OnboardingStepsState) => OnboardingStepsState,
	now: Date = new Date()
): DraftActionResult {
	const draft = getOwnedDraft(db, draftId, userId);
	if (!draft || draft.status !== 'in_progress') {
		return { ok: false, error: 'Onboarding session not found or already closed.' };
	}

	const nextSteps = OnboardingStepsStateSchema.parse(updater(structuredClone(draft.steps)));
	const nowIso = now.toISOString();

	db.update(daemonOnboardingDrafts)
		.set({
			stepsJson: JSON.stringify(nextSteps),
			updatedAt: nowIso
		})
		.where(eq(daemonOnboardingDrafts.draftId, draftId))
		.run();

	return {
		ok: true,
		draft: {
			...draft,
			steps: nextSteps,
			canSubmit: canSubmitDraft(nextSteps),
			updatedAt: nowIso
		}
	};
}

export function submitOnboardingDraft(
	db: CoordinatorDb,
	draftId: string,
	userId: string,
	now: Date = new Date()
): DraftActionResult {
	const draft = getOwnedDraft(db, draftId, userId);
	if (!draft || draft.status !== 'in_progress') {
		return { ok: false, error: 'Onboarding session not found or already closed.' };
	}

	if (!canSubmitDraft(draft.steps)) {
		const missing = missingRequiredStepLabels(draft.steps);
		return {
			ok: false,
			error: `Complete required steps before submitting: ${missing.join(', ')}.`
		};
	}

	const nowIso = now.toISOString();
	if (draft.daemonId && draft.daemonToken) {
		upsertUserDaemonLink(
			db,
			{
				userId,
				daemonId: draft.daemonId,
				daemonUrl: draft.daemonUrl,
				daemonToken: draft.daemonToken
			},
			now
		);
	}

	db.update(daemonOnboardingDrafts)
		.set({
			status: 'submitted',
			daemonToken: null,
			pairingPayload: null,
			updatedAt: nowIso
		})
		.where(eq(daemonOnboardingDrafts.draftId, draftId))
		.run();

	return {
		ok: true,
		draft: {
			...draft,
			status: 'submitted',
			daemonToken: null,
			pairingPayload: null,
			updatedAt: nowIso
		}
	};
}

export function cancelOnboardingDraft(
	db: CoordinatorDb,
	draftId: string,
	userId: string,
	now: Date = new Date()
): DraftActionResult {
	const draft = getOwnedDraft(db, draftId, userId);
	if (!draft) {
		return { ok: false, error: 'Onboarding session not found.' };
	}
	if (draft.status !== 'in_progress') {
		return { ok: true, draft };
	}

	revokeReviewerToken(db, draft.reviewerTokenId, now);

	if (draft.daemonId) {
		const submittedOther = db
			.select({ draftId: daemonOnboardingDrafts.draftId })
			.from(daemonOnboardingDrafts)
			.where(
				and(
					eq(daemonOnboardingDrafts.daemonId, draft.daemonId),
					eq(daemonOnboardingDrafts.status, 'submitted')
				)
			)
			.get();
		if (!submittedOther) {
			db.delete(daemons).where(eq(daemons.daemonId, draft.daemonId)).run();
		}
	}

	const nowIso = now.toISOString();
	db.update(daemonOnboardingDrafts)
		.set({
			status: 'canceled',
			daemonToken: null,
			pairingPayload: null,
			updatedAt: nowIso
		})
		.where(eq(daemonOnboardingDrafts.draftId, draftId))
		.run();

	return {
		ok: true,
		draft: {
			...draft,
			status: 'canceled',
			daemonToken: null,
			pairingPayload: null,
			updatedAt: nowIso
		}
	};
}

export function listInProgressDraftsForUser(
	db: CoordinatorDb,
	userId: string
): OnboardingDraftView[] {
	const rows = db
		.select()
		.from(daemonOnboardingDrafts)
		.where(
			and(
				eq(daemonOnboardingDrafts.userId, userId),
				eq(daemonOnboardingDrafts.status, 'in_progress')
			)
		)
		.orderBy(desc(daemonOnboardingDrafts.updatedAt))
		.all();
	return rows.map(rowToDraftView);
}

export function listDaemonsForDirectory(
	db: CoordinatorDb,
	currentReviewerId: string,
	now: Date = new Date()
): DaemonDirectoryItem[] {
	const daemonRows = db.select().from(daemons).all();
	const userRows = db
		.select({
			id: user.id,
			name: user.name,
			email: user.email,
			slackId: user.slackId
		})
		.from(user)
		.all();

	const draftRows = db
		.select({
			daemonId: daemonOnboardingDrafts.daemonId,
			status: daemonOnboardingDrafts.status
		})
		.from(daemonOnboardingDrafts)
		.all();

	const programNameRows = db
		.select({
			programId: programNames.programId,
			name: programNames.name
		})
		.from(programNames)
		.all();
	const programNameMap = new Map<string, string>();
	for (const p of programNameRows) {
		programNameMap.set(p.programId, p.name);
	}

	const submittedDaemonIds = new Set<string>();
	const inProgressDaemonIds = new Set<string>();
	for (const d of draftRows) {
		if (!d.daemonId) continue;
		if (d.status === 'submitted') submittedDaemonIds.add(d.daemonId);
		if (d.status === 'in_progress') inProgressDaemonIds.add(d.daemonId);
	}

	const userByReviewer = new Map<string, { name: string; email: string }>();
	for (const u of userRows) {
		userByReviewer.set(u.id, { name: u.name, email: u.email });
		if (u.slackId) {
			userByReviewer.set(u.slackId, { name: u.name, email: u.email });
		}
	}

	const nowMs = now.getTime();
	const items: DaemonDirectoryItem[] = [];

	for (const row of daemonRows) {
		if (inProgressDaemonIds.has(row.daemonId) && !submittedDaemonIds.has(row.daemonId)) {
			continue;
		}
		let programs: string[] = [];
		try {
			const parsed = JSON.parse(row.programsJson) as unknown;
			if (Array.isArray(parsed)) {
				programs = parsed.filter((p): p is string => typeof p === 'string');
			}
		} catch {
			programs = [];
		}

		const owner = userByReviewer.get(row.reviewerId);
		const lastSeenMs = Date.parse(row.lastSeenAt);
		const online = Number.isFinite(lastSeenMs) && nowMs - lastSeenMs <= ONLINE_THRESHOLD_MS;

		items.push({
			daemonId: row.daemonId,
			reviewerId: row.reviewerId,
			ownerName: owner?.name || row.reviewerId,
			ownerEmail: owner?.email ?? null,
			isMine: row.reviewerId === currentReviewerId,
			online,
			platform: row.platform,
			version: row.version,
			sandboxMode: row.sandboxMode,
			programs,
			programEntries: programs.map((id) => ({ id, name: programNameMap.get(id) ?? id })),
			registeredAt: row.registeredAt,
			lastSeenAt: row.lastSeenAt
		});
	}

	items.sort((a, b) => {
		if (a.isMine !== b.isMine) return a.isMine ? -1 : 1;
		if (a.online !== b.online) return a.online ? -1 : 1;
		return b.lastSeenAt.localeCompare(a.lastSeenAt);
	});

	return items;
}

export interface DaemonSettingsData {
	daemon: DaemonDirectoryItem;
	link: UserDaemonLink | null;
	programNames: Record<string, string>;
}

export function getDaemonForSettings(
	db: CoordinatorDb,
	daemonId: string,
	userId: string,
	reviewerId: string,
	now: Date = new Date()
): DaemonSettingsData | null {
	const row = db.select().from(daemons).where(eq(daemons.daemonId, daemonId)).get();
	if (!row || row.reviewerId !== reviewerId) return null;

	const programNameRows = db.select().from(programNames).all();
	const progMap: Record<string, string> = {};
	for (const p of programNameRows) {
		progMap[p.programId] = p.name;
	}

	let programs: string[] = [];
	try {
		const parsed = JSON.parse(row.programsJson) as unknown;
		if (Array.isArray(parsed)) {
			programs = parsed.filter((p): p is string => typeof p === 'string');
		}
	} catch {
		programs = [];
	}

	const owner = db.select({ name: user.name, email: user.email }).from(user).where(eq(user.id, userId)).get();
	const lastSeenMs = Date.parse(row.lastSeenAt);
	const online = Number.isFinite(lastSeenMs) && now.getTime() - lastSeenMs <= ONLINE_THRESHOLD_MS;

	const link =
		db
			.select()
			.from(userDaemonLinks)
			.where(and(eq(userDaemonLinks.userId, userId), eq(userDaemonLinks.daemonId, daemonId)))
			.get() ?? null;

	return {
		daemon: {
			daemonId: row.daemonId,
			reviewerId: row.reviewerId,
			ownerName: owner?.name || row.reviewerId,
			ownerEmail: owner?.email ?? null,
			isMine: true,
			online,
			platform: row.platform,
			version: row.version,
			sandboxMode: row.sandboxMode,
			programs,
			programEntries: programs.map((id) => ({ id, name: progMap[id] ?? id })),
			registeredAt: row.registeredAt,
			lastSeenAt: row.lastSeenAt
		},
		link,
		programNames: progMap
	};
}

export function unregisterDaemon(
	db: CoordinatorDb,
	daemonId: string,
	userId: string,
	reviewerId: string,
	now: Date = new Date()
): { ok: true } | { ok: false; error: string } {
	const existing = db.select().from(daemons).where(eq(daemons.daemonId, daemonId)).get();
	if (!existing) return { ok: false, error: 'Daemon not found.' };
	if (existing.reviewerId !== reviewerId) {
		return { ok: false, error: 'You can only unregister your own daemons.' };
	}

	db.transaction((tx) => {
		tx.delete(daemonLeases).where(eq(daemonLeases.daemonId, daemonId)).run();
		tx.delete(userDaemonLinks)
			.where(and(eq(userDaemonLinks.userId, userId), eq(userDaemonLinks.daemonId, daemonId)))
			.run();
		tx.delete(daemons).where(eq(daemons.daemonId, daemonId)).run();
	});

	logActivity(
		db,
		{
			reviewerId,
			action: 'daemon.unregistered',
			targetType: 'daemon',
			targetId: daemonId,
			details: { platform: existing.platform, version: existing.version }
		},
		now
	);

	return { ok: true };
}
