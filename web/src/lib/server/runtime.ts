import { ASH_HEARTBEAT_INTERVAL_MS, ASH_LEASE_TTL_MS } from '$app/env/private';
import {
	CoordinatorError,
	CoordinatorService,
	DEFAULT_HEARTBEAT_INTERVAL_MS,
	DEFAULT_LEASE_TTL_MS
} from './coordinator';
import { getDb, type CoordinatorDb } from './db';
import { eventHub } from './events';

interface SchemaIssue {
	path: (string | number)[];
	message: string;
}

interface SafeParseSchema<T> {
	safeParse(
		data: unknown
	): { success: true; data: T } | { success: false; error: { issues: SchemaIssue[] } };
}

let cachedCoordinator: CoordinatorService | null = null;

export async function getCoordinator(): Promise<{
	db: CoordinatorDb;
	coordinator: CoordinatorService;
}> {
	const db = await getDb();
	if (!cachedCoordinator) {
		cachedCoordinator = new CoordinatorService(db, {
			leaseTtlMs: ASH_LEASE_TTL_MS ?? DEFAULT_LEASE_TTL_MS,
			heartbeatIntervalMs: ASH_HEARTBEAT_INTERVAL_MS ?? DEFAULT_HEARTBEAT_INTERVAL_MS,
			events: eventHub
		});
	}
	return { db, coordinator: cachedCoordinator };
}

export async function parseJsonBody<T>(
	request: Request,
	schema: SafeParseSchema<T>
): Promise<{ ok: true; data: T } | { ok: false; response: Response }> {
	let raw: unknown;
	try {
		raw = await request.json();
	} catch {
		return {
			ok: false,
			response: Response.json({ error: 'Invalid JSON request body.' }, { status: 400 })
		};
	}
	const parsed = schema.safeParse(raw);
	if (!parsed.success) {
		return {
			ok: false,
			response: Response.json(
				{
					error: 'Request validation failed.',
					issues: parsed.error.issues.map((i) => ({
						path: i.path.join('.'),
						message: i.message
					}))
				},
				{ status: 400 }
			)
		};
	}
	return { ok: true, data: parsed.data };
}

export function handleCoordinatorError(err: unknown): Response {
	if (err instanceof CoordinatorError) {
		return Response.json({ error: err.message }, { status: err.status });
	}
	const message = err instanceof Error ? err.message : String(err);
	return Response.json({ error: message }, { status: 500 });
}

export function assertReviewerMatches(
	bodyReviewerId: string,
	tokenReviewerId: string
): Response | null {
	if (bodyReviewerId !== tokenReviewerId) {
		return Response.json(
			{
				error: `Token belongs to reviewer "${tokenReviewerId}", not "${bodyReviewerId}".`
			},
			{ status: 403 }
		);
	}
	return null;
}
