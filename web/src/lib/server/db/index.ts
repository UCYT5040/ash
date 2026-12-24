import type { Database as BunDatabase } from 'bun:sqlite';
import type { BunSQLiteDatabase } from 'drizzle-orm/bun-sqlite';
import { DATABASE_URL } from '$app/env/private';
import { ensureSchema } from './init';
import * as schema from './schema';

export type CoordinatorDb = BunSQLiteDatabase<typeof schema>;

let cached: { sqlite: BunDatabase; db: CoordinatorDb } | null = null;
let initPromise: Promise<{ sqlite: BunDatabase; db: CoordinatorDb }> | null = null;

// Lazily loads bun:sqlite + drizzle-orm/bun-sqlite so Node-based `vite build`
// route analysis never tries to resolve the `bun:` URL scheme at import time.
async function initDb(): Promise<{ sqlite: BunDatabase; db: CoordinatorDb }> {
	if (cached) return cached;
	if (!initPromise) {
		initPromise = (async () => {
			if (!DATABASE_URL) throw new Error('DATABASE_URL is not set');
			const sqlitePath = DATABASE_URL.startsWith('file:')
				? DATABASE_URL.slice('file:'.length)
				: DATABASE_URL;
			const [{ Database }, { drizzle }] = await Promise.all([
				import('bun:sqlite'),
				import('drizzle-orm/bun-sqlite')
			]);
			const sqlite = new Database(sqlitePath);
			ensureSchema(sqlite);
			const db = drizzle(sqlite, { schema });
			cached = { sqlite, db };
			return cached;
		})();
	}
	return await initPromise;
}

export async function getDb(): Promise<CoordinatorDb> {
	return (await initDb()).db;
}

export async function getSqlite(): Promise<BunDatabase> {
	return (await initDb()).sqlite;
}
