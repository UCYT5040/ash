import type { LayoutServerLoad } from './$types';
import { requireAuthenticatedReviewer } from '#lib/server/guard';

export const load: LayoutServerLoad = async ({ locals, request }) => {
	const { user, reviewerId } = await requireAuthenticatedReviewer(locals, request);
	return {
		user: {
			id: user.id,
			name: user.name,
			email: user.email,
			slackId: user.slackId ?? null
		},
		reviewerId
	};
};
