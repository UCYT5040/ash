import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';
import { getDb } from '#lib/server/db';
import { requireAuthenticatedReviewer } from '#lib/server/guard';
import { createOnboardingDraft } from '#lib/server/onboarding';

export const load: PageServerLoad = async ({ locals, request, url }) => {
	const { user, reviewerId } = await requireAuthenticatedReviewer(locals, request);
	const db = await getDb();

	const draft = createOnboardingDraft(db, {
		userId: user.id,
		reviewerId,
		webOrigin: url.origin,
		coordinatorUrl: url.origin
	});

	throw redirect(302, `/daemons/onboarding/${draft.draftId}/pair`);
};
