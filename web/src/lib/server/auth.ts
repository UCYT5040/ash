import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import type { CoordinatorDb } from './db';
import { reviewerTokens } from './db/schema';

export const TOKEN_PREFIX = 'ash_rv_';

export interface AuthenticatedReviewer {
	tokenId: string;
	reviewerId: string;
	label: string | null;
}

export interface IssuedReviewerToken {
	tokenId: string;
	reviewerId: string;
	label: string | null;
	token: string;
	createdAt: string;
}

export function hashToken(token: string): string {
	return createHash('sha256').update(token, 'utf8').digest('hex');
}

function hashesEqual(aHex: string, bHex: string): boolean {
	const a = Buffer.from(aHex, 'hex');
	const b = Buffer.from(bHex, 'hex');
	if (a.length !== b.length) return false;
	return timingSafeEqual(a, b);
}

export function issueReviewerToken(
	database: CoordinatorDb,
	reviewerId: string,
	label?: string,
	now: Date = new Date()
): IssuedReviewerToken {
	const trimmedReviewer = reviewerId.trim();
	if (!trimmedReviewer) {
		throw new Error('reviewerId must be non-empty.');
	}
	const tokenId = randomUUID();
	const token = `${TOKEN_PREFIX}${randomBytes(24).toString('base64url')}`;
	const tokenHash = hashToken(token);
	const createdAt = now.toISOString();
	const cleanLabel = label?.trim() || null;

	database
		.insert(reviewerTokens)
		.values({
			tokenId,
			reviewerId: trimmedReviewer,
			label: cleanLabel,
			tokenHash,
			createdAt
		})
		.run();

	return {
		tokenId,
		reviewerId: trimmedReviewer,
		label: cleanLabel,
		token,
		createdAt
	};
}

export function revokeReviewerToken(
	database: CoordinatorDb,
	tokenId: string,
	now: Date = new Date()
): boolean {
	const existing = database
		.select()
		.from(reviewerTokens)
		.where(and(eq(reviewerTokens.tokenId, tokenId), isNull(reviewerTokens.revokedAt)))
		.get();
	if (!existing) return false;

	database
		.update(reviewerTokens)
		.set({ revokedAt: now.toISOString() })
		.where(eq(reviewerTokens.tokenId, tokenId))
		.run();
	return true;
}

export function verifyReviewerToken(
	database: CoordinatorDb,
	rawToken: string,
	now: Date = new Date()
): AuthenticatedReviewer | null {
	const token = rawToken.trim();
	if (!token) return null;

	const candidateHash = hashToken(token);
	const row = database
		.select()
		.from(reviewerTokens)
		.where(eq(reviewerTokens.tokenHash, candidateHash))
		.get();

	if (!row || row.revokedAt) return null;
	if (!hashesEqual(candidateHash, row.tokenHash)) return null;

	database
		.update(reviewerTokens)
		.set({ lastUsedAt: now.toISOString() })
		.where(eq(reviewerTokens.tokenId, row.tokenId))
		.run();

	return {
		tokenId: row.tokenId,
		reviewerId: row.reviewerId,
		label: row.label
	};
}

export function extractBearerToken(request: Request): string | null {
	const header = request.headers.get('authorization');
	if (!header) return null;
	const match = header.match(/^Bearer\s+(.+)$/i);
	return match?.[1]?.trim() || null;
}

export function requireReviewerAuth(
	request: Request,
	database: CoordinatorDb
): { ok: true; auth: AuthenticatedReviewer } | { ok: false; response: Response } {
	const token = extractBearerToken(request);
	if (!token) {
		return {
			ok: false,
			response: Response.json(
				{ error: 'Missing Authorization: Bearer <token> header.' },
				{ status: 401 }
			)
		};
	}

	const auth = verifyReviewerToken(database, token);
	if (!auth) {
		return {
			ok: false,
			response: Response.json({ error: 'Invalid or revoked reviewer token.' }, { status: 401 })
		};
	}

	return { ok: true, auth };
}
