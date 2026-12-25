import { sveltekitCookies } from 'better-auth/svelte-kit';
import {
	ALLOWED_SLACK_IDS,
	BETTER_AUTH_SECRET,
	BETTER_AUTH_URL,
	HACKCLUB_AUTH_CLIENT_ID,
	HACKCLUB_AUTH_CLIENT_SECRET
} from '$app/env/private';
import { getRequestEvent } from '$app/server';
import {
	createBetterAuth,
	type AshAuth,
	type AuthSession,
	type AuthUser,
	type BetterAuthFactoryConfig
} from './better-auth-core';
import { getDb } from './db';

export {
	createBetterAuth,
	type AshAuth,
	type AuthSession,
	type AuthUser,
	type BetterAuthFactoryConfig
};

let cachedAuth: AshAuth | null = null;
let authInitPromise: Promise<AshAuth> | null = null;

// Lazily initializes Better Auth + SQLite so Node-based `vite build` route
// analysis never tries to load `bun:sqlite`.
export async function getAuth(): Promise<AshAuth> {
	if (cachedAuth) return cachedAuth;
	if (!authInitPromise) {
		authInitPromise = (async () => {
			const db = await getDb();
			const instance = createBetterAuth(db, {
				secret: BETTER_AUTH_SECRET,
				baseURL: BETTER_AUTH_URL,
				hackClubClientId: HACKCLUB_AUTH_CLIENT_ID,
				hackClubClientSecret: HACKCLUB_AUTH_CLIENT_SECRET,
				allowedSlackIds: ALLOWED_SLACK_IDS,
				// Must remain the last plugin so Better Auth cookies propagate on SvelteKit responses.
				extraPlugins: [sveltekitCookies(getRequestEvent)]
			});
			cachedAuth = instance;
			return instance;
		})();
	}
	return await authInitPromise;
}
