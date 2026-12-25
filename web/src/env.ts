import { defineEnvVars } from '@sveltejs/kit/env';
import { parseAllowedSlackIds } from './lib/server/whitelist';

function optionalPositiveInt(name: string, fallback: number) {
	return (value: string | undefined): number => {
		if (!value?.trim()) return fallback;
		const parsed = Number.parseInt(value, 10);
		if (!Number.isSafeInteger(parsed) || parsed < 1) {
			throw new Error(`${name} must be a positive integer in milliseconds`);
		}
		return parsed;
	};
}

function optionalString(value: string | undefined): string | undefined {
	const trimmed = value?.trim();
	return trimmed ? trimmed : undefined;
}

export const variables = defineEnvVars({
	DATABASE_URL: { description: 'The SQLite database file path.' },
	BETTER_AUTH_SECRET: {
		description: 'Random secret used by Better Auth to sign cookies and tokens.'
	},
	BETTER_AUTH_URL: {
		description: 'Optional public origin for Better Auth callbacks (e.g. http://localhost:5173).',
		schema: optionalString
	},
	HACKCLUB_AUTH_CLIENT_ID: {
		description: 'Hack Club Auth OAuth client ID.'
	},
	HACKCLUB_AUTH_CLIENT_SECRET: {
		description: 'Hack Club Auth OAuth client secret.'
	},
	ALLOWED_SLACK_IDS: {
		description: 'Optional comma-separated Slack ID whitelist (leave empty to allow any user).',
		schema: parseAllowedSlackIds
	},
	ASH_LEASE_TTL_MS: {
		description: 'Optional default daemon lease TTL in milliseconds (default: 120000).',
		schema: optionalPositiveInt('ASH_LEASE_TTL_MS', 120_000)
	},
	ASH_HEARTBEAT_INTERVAL_MS: {
		description: 'Optional daemon heartbeat interval in milliseconds (default: 30000).',
		schema: optionalPositiveInt('ASH_HEARTBEAT_INTERVAL_MS', 30_000)
	}
});
