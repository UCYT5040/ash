import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ params }) => {
	throw redirect(
		302,
		`/review/${encodeURIComponent(params.program)}/${encodeURIComponent(params.id)}/overview`
	);
};
