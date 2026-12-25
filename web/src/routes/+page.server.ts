import type { PageServerLoad } from './$types';

export const load: PageServerLoad = ({ url }) => {
	const error = url.searchParams.get('error')?.trim() || null;
	const errorDescription = url.searchParams.get('error_description')?.trim() || null;

	let errorTitle: string | null = null;
	let errorMessage: string | null = null;
	if (error === 'NOT_WHITELISTED') {
		errorTitle = 'Access denied';
		errorMessage = 'Your Slack account is not on the ASH allowlist.';
	} else if (error) {
		errorTitle = 'Sign-in failed';
		errorMessage = errorDescription || error;
	}

	return { errorTitle, errorMessage };
};
