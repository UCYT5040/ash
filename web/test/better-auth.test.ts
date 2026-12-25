import { Database } from 'bun:sqlite';
import { describe, expect, test } from 'bun:test';
import { drizzle } from 'drizzle-orm/bun-sqlite';
import { createBetterAuth } from '../src/lib/server/better-auth-core';
import { ensureSchema } from '../src/lib/server/db/init';
import * as schema from '../src/lib/server/db/schema';
import { isSlackIdAllowed, parseAllowedSlackIds } from '../src/lib/server/whitelist';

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

describe('Slack ID whitelist', () => {
	test('parseAllowedSlackIds returns null when unset/empty and deduplicates entries', () => {
		expect(parseAllowedSlackIds(undefined)).toBeNull();
		expect(parseAllowedSlackIds('')).toBeNull();
		expect(parseAllowedSlackIds(' ,  , ')).toBeNull();
		expect(parseAllowedSlackIds(' U08HC7N4JJW , U0921E013H7, U08HC7N4JJW ')).toEqual([
			'U08HC7N4JJW',
			'U0921E013H7'
		]);
	});

	test('isSlackIdAllowed allows anyone when disabled and restricts when enabled', () => {
		expect(isSlackIdAllowed(null, null)).toBe(true);
		expect(isSlackIdAllowed('U_ANYONE', [])).toBe(true);
		expect(isSlackIdAllowed('U08HC7N4JJW', ['U08HC7N4JJW'])).toBe(true);
		expect(isSlackIdAllowed('U0921E013H7', ['U08HC7N4JJW'])).toBe(false);
		expect(isSlackIdAllowed(null, ['U08HC7N4JJW'])).toBe(false);
	});

	test('databaseHooks.user.create.before blocks non-whitelisted users and allows whitelisted or disabled', async () => {
		const { sqlite, db } = makeTestDb();
		try {
			const restricted = createBetterAuth(db, {
				secret: 'test-secret-at-least-32-chars-long!',
				baseURL: 'http://localhost:5173',
				hackClubClientId: 'test_cid',
				hackClubClientSecret: 'test_csecret',
				allowedSlackIds: ['U08HC7N4JJW']
			});
			const restrictHook = restricted.options.databaseHooks?.user?.create?.before;
			expect(restrictHook).toBeDefined();

			const baseUser = {
				id: 'u1',
				name: 'Test',
				email: 'test@example.com',
				emailVerified: true,
				createdAt: new Date(),
				updatedAt: new Date()
			};

			await expect(
				restrictHook!({ ...baseUser, slackId: 'U0921E013H7' } as never, null)
			).rejects.toMatchObject({
				body: { code: 'NOT_WHITELISTED' }
			});

			const allowedRes = await restrictHook!(
				{ ...baseUser, slackId: 'U08HC7N4JJW' } as never,
				null
			);
			expect(allowedRes).toBeTruthy();

			const open = createBetterAuth(db, {
				secret: 'test-secret-at-least-32-chars-long!',
				baseURL: 'http://localhost:5173',
				hackClubClientId: 'test_cid',
				hackClubClientSecret: 'test_csecret',
				allowedSlackIds: null
			});
			const openHook = open.options.databaseHooks?.user?.create?.before;
			const openRes = await openHook!({ ...baseUser, slackId: 'U_ANYONE' } as never, null);
			expect(openRes).toBeTruthy();
		} finally {
			sqlite.close();
		}
	});

	test('slackId is accepted from OAuth profile mapping and blocked on client /update-user and /sign-up/email', async () => {
		const { sqlite, db } = makeTestDb();
		try {
			const auth = createBetterAuth(db, {
				secret: 'test-secret-at-least-32-chars-long!',
				baseURL: 'http://localhost:5173',
				hackClubClientId: 'test_cid',
				hackClubClientSecret: 'test_csecret',
				allowedSlackIds: ['U0921E013H7']
			});

			// Better Auth strips `input: false` fields in parseAdditionalUserInputFromProviderProfile.
			expect(auth.options.user?.additionalFields?.slackId?.input).not.toBe(false);

			const genericPlugin = auth.options.plugins?.find((p) => p.id === 'generic-oauth') as
				| {
						options?: {
							config?: Array<{
								providerId: string;
								mapProfileToUser?: (profile: Record<string, unknown>) => Record<string, unknown>;
							}>;
						};
				  }
				| undefined;
			const hcProvider = genericPlugin?.options?.config?.find((c) => c.providerId === 'hackclub');
			expect(hcProvider?.mapProfileToUser).toBeDefined();

			const mapped = hcProvider!.mapProfileToUser!({
				sub: 'ident!1',
				email: 'a@b.com',
				email_verified: true,
				name: 'Test',
				slack_id: 'U0921E013H7'
			});
			expect(mapped.slackId).toBe('U0921E013H7');

			const createHook = auth.options.databaseHooks?.user?.create?.before;
			expect(createHook).toBeDefined();
			await expect(
				createHook!(
					{
						id: 'u1',
						name: 'Test',
						email: 'test@example.com',
						emailVerified: true,
						slackId: 'U0921E013H7',
						createdAt: new Date(),
						updatedAt: new Date()
					} as never,
					{ path: '/sign-up/email' } as never
				)
			).rejects.toMatchObject({
				body: { code: 'SLACK_ID_READONLY' }
			});

			const updateHook = auth.options.databaseHooks?.user?.update?.before;
			expect(updateHook).toBeDefined();
			await expect(
				updateHook!({ slackId: 'U0921E013H7' } as never, { path: '/update-user' } as never)
			).rejects.toMatchObject({
				body: { code: 'SLACK_ID_READONLY' }
			});

			const oauthUpdate = await updateHook!(
				{ slackId: 'U0921E013H7' } as never,
				{ path: '/callback/hackclub' } as never
			);
			expect(oauthUpdate).toEqual({ data: { slackId: 'U0921E013H7' } });
		} finally {
			sqlite.close();
		}
	});
});
