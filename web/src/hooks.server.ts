import type { Handle } from '@sveltejs/kit/hooks';
import { building } from '$app/env';
import { svelteKitHandler } from 'better-auth/svelte-kit';
import { getAuth } from '#lib/server/better-auth';

export const handle: Handle = async ({ event, resolve }) => {
	if (building) {
		event.locals.session = null;
		event.locals.user = null;
		return resolve(event);
	}

	// Daemon coordinator endpoints authenticate with per-reviewer bearer tokens.
	if (event.url.pathname.startsWith('/api/v1/')) {
		event.locals.session = null;
		event.locals.user = null;
		return resolve(event);
	}

	const auth = await getAuth();

	if (!event.url.pathname.startsWith('/api/auth/')) {
		const sessionData = await auth.api.getSession({
			headers: event.request.headers
		});
		event.locals.session = sessionData?.session ?? null;
		event.locals.user = sessionData?.user ?? null;
	} else {
		event.locals.session = null;
		event.locals.user = null;
	}

	return svelteKitHandler({ event, resolve, auth, building });
};
