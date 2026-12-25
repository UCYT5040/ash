import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { createBetterAuth } from '../src/lib/server/better-auth-core';
import { ensureSchema } from '../src/lib/server/db/init';
import * as schema from '../src/lib/server/db/schema';

function makeTestDb() {
	const sqlite = new Database(':memory:');
	ensureSchema(sqlite);
	const db = drizzle(sqlite, { schema });
	return { sqlite, db };
}

describe('web Better Auth (Hack Club Auth)', () => {
	test('throws when required auth secrets/credentials are empty', () => {
		const { sqlite, db } = makeTestDb();
		try {
			expect(() =>
				createBetterAuth(db, {
					secret: '',
					baseURL: 'http://localhost:5173',
					hackClubClientId: 'test_cid',
					hackClubClientSecret: 'test_csecret'
				})
			).toThrow();
			expect(() =>
				createBetterAuth(db, {
					secret: 'test-secret-at-least-32-chars-long!',
					baseURL: 'http://localhost:5173',
					hackClubClientId: '   ',
					hackClubClientSecret: 'test_csecret'
				})
			).toThrow();
			expect(() =>
				createBetterAuth(db, {
					secret: 'test-secret-at-least-32-chars-long!',
					baseURL: 'http://localhost:5173',
					hackClubClientId: 'test_cid',
					hackClubClientSecret: ''
				})
			).toThrow();
		} finally {
			sqlite.close();
		}
	});

	test('returns null session cleanly and builds Hack Club OAuth redirect URL', async () => {
		const { sqlite, db } = makeTestDb();
		try {
			const auth = createBetterAuth(db, {
				secret: 'test-secret-at-least-32-chars-long!',
				baseURL: 'http://localhost:5173',
				hackClubClientId: 'test_cid',
				hackClubClientSecret: 'test_csecret'
			});

			const session = await auth.api.getSession({ headers: new Headers() });
			expect(session).toBeNull();

			const signInRes = await auth.api.signInSocial({
				body: {
					provider: 'hackclub',
					callbackURL: '/dashboard'
				},
				headers: new Headers()
			});

			expect(signInRes?.url).toBeDefined();
			const authUrl = new URL(signInRes.url!);
			expect(authUrl.origin).toBe('https://auth.hackclub.com');
			expect(authUrl.pathname).toBe('/oauth/authorize');
			expect(authUrl.searchParams.get('client_id')).toBe('test_cid');
			expect(authUrl.searchParams.get('redirect_uri')).toBe(
				'http://localhost:5173/api/auth/callback/hackclub'
			);
			expect(authUrl.searchParams.get('code_challenge')).toBeTruthy();

			const scopes = (authUrl.searchParams.get('scope') ?? '').split(/\s+/);
			expect(scopes).toContain('openid');
			expect(scopes).toContain('profile');
			expect(scopes).toContain('email');
			expect(scopes).toContain('slack_id');
		} finally {
			sqlite.close();
		}
	});
});
