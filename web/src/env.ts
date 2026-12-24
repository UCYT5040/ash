import { defineEnvVars } from '@sveltejs/kit/env';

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

export const variables = defineEnvVars({
	DATABASE_URL: { description: 'The SQLite database file path.' },
	ASH_LEASE_TTL_MS: {
		description: 'Optional default daemon lease TTL in milliseconds (default: 120000).',
		schema: optionalPositiveInt('ASH_LEASE_TTL_MS', 120_000)
	},
	ASH_HEARTBEAT_INTERVAL_MS: {
		description: 'Optional daemon heartbeat interval in milliseconds (default: 30000).',
		schema: optionalPositiveInt('ASH_HEARTBEAT_INTERVAL_MS', 30_000)
	}
});
