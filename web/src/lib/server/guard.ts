import { redirect } from '@sveltejs/kit';
import { ALLOWED_SLACK_IDS } from '$app/env/private';
import { getAuth, type AuthUser } from './better-auth';
import { isSlackIdAllowed } from './whitelist';

export interface AuthenticatedReviewerContext {
	user: AuthUser;
	reviewerId: string;
}

export async function requireAuthenticatedReviewer(
	locals: App.Locals,
	request: Request
): Promise<AuthenticatedReviewerContext> {
	if (!locals.session || !locals.user) {
		throw redirect(302, '/');
	}

	if (!isSlackIdAllowed(locals.user.slackId, ALLOWED_SLACK_IDS)) {
		const auth = await getAuth();
		await auth.api.signOut({ headers: request.headers });
		throw redirect(302, '/?error=NOT_WHITELISTED');
	}

	return {
		user: locals.user,
		reviewerId: locals.user.slackId?.trim() || locals.user.id
	};
}
