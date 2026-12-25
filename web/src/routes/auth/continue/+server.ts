import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getAuth } from '#lib/server/better-auth';

export const GET: RequestHandler = async ({ locals, request }) => {
	if (locals.session) {
		throw redirect(302, '/dashboard');
	}

	const auth = await getAuth();
	const result = await auth.api.signInSocial({
		body: {
			provider: 'hackclub',
			callbackURL: '/dashboard'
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
