import { redirect } from '@sveltejs/kit';
import { ALLOWED_SLACK_IDS } from '$app/env/private';
import type { PageServerLoad } from './$types';
import { getAuth } from '#lib/server/better-auth';
import { isSlackIdAllowed } from '#lib/server/whitelist';

export const load: PageServerLoad = async ({ locals, request }) => {
	if (!locals.session) {
		throw redirect(302, '/');
	}

	if (!isSlackIdAllowed(locals.user?.slackId, ALLOWED_SLACK_IDS)) {
		const auth = await getAuth();
		await auth.api.signOut({ headers: request.headers });
		throw redirect(302, '/?error=NOT_WHITELISTED');
	}

	return {};
};
