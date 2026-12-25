import { redirect } from '@sveltejs/kit';
import { ALLOWED_SLACK_IDS } from '$app/env/private';
import type { RequestHandler } from './$types';
import { getAuth } from '#lib/server/better-auth';
import { isSlackIdAllowed } from '#lib/server/whitelist';

export const GET: RequestHandler = async ({ locals, request }) => {
	const auth = await getAuth();

	if (locals.session) {
		if (isSlackIdAllowed(locals.user?.slackId, ALLOWED_SLACK_IDS)) {
			throw redirect(302, '/dashboard');
		}
		await auth.api.signOut({ headers: request.headers });
		throw redirect(302, '/?error=NOT_WHITELISTED');
	}

	const result = await auth.api.signInSocial({
		body: {
			provider: 'hackclub',
			callbackURL: '/dashboard',
			errorCallbackURL: '/'
		},
		headers: request.headers
	});

	if (result?.url) {
		throw redirect(302, result.url, { external: true });
	}

	return Response.json(
		{ error: 'Could not generate Hack Club Auth redirect URL.' },
		{ status: 500 }
	);
};
