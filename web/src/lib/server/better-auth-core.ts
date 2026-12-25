import { betterAuth, type BetterAuthPlugin } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { genericOAuth } from 'better-auth/plugins';
import type { CoordinatorDb } from './db';
import * as schema from './db/schema';

export interface BetterAuthFactoryConfig {
	secret: string;
	baseURL?: string;
	hackClubClientId: string;
	hackClubClientSecret: string;
	extraPlugins?: BetterAuthPlugin[];
}

export function createBetterAuth(db: CoordinatorDb, config: BetterAuthFactoryConfig) {
	const secret = config.secret.trim();
	const clientId = config.hackClubClientId.trim();
	const clientSecret = config.hackClubClientSecret.trim();

	if (!secret) {
		throw new Error('BETTER_AUTH_SECRET is required and cannot be empty.');
	}
	if (!clientId) {
		throw new Error('HACKCLUB_AUTH_CLIENT_ID is required and cannot be empty.');
	}
	if (!clientSecret) {
		throw new Error('HACKCLUB_AUTH_CLIENT_SECRET is required and cannot be empty.');
	}

	return betterAuth({
		secret,
		...(config.baseURL?.trim() ? { baseURL: config.baseURL.trim() } : {}),
		database: drizzleAdapter(db, {
			provider: 'sqlite',
			schema: {
				user: schema.user,
				session: schema.session,
				account: schema.account,
				verification: schema.verification
			}
		}),
		user: {
			additionalFields: {
				slackId: {
					type: 'string',
					required: false,
					input: false
				}
			}
		},
		plugins: [
			genericOAuth({
				config: [
					{
						providerId: 'hackclub',
						name: 'Hack Club',
						discoveryUrl: 'https://auth.hackclub.com/.well-known/openid-configuration',
						authorizationUrl: 'https://auth.hackclub.com/oauth/authorize',
						tokenUrl: 'https://auth.hackclub.com/oauth/token',
						userInfoUrl: 'https://auth.hackclub.com/oauth/userinfo',
						clientId,
						clientSecret,
						scopes: ['openid', 'profile', 'email', 'slack_id'],
						pkce: true,
						mapProfileToUser: (profile) => ({
							name:
								(typeof profile.name === 'string' && profile.name.trim()) ||
								(typeof profile.nickname === 'string' && profile.nickname.trim()) ||
								(typeof profile.email === 'string' ? profile.email : 'Hack Clubber'),
							email: typeof profile.email === 'string' ? profile.email : '',
							emailVerified: Boolean(profile.email_verified),
							slackId: typeof profile.slack_id === 'string' ? profile.slack_id : null
						})
					}
				]
			}),
			...(config.extraPlugins ?? [])
		]
	});
}

export type AshAuth = ReturnType<typeof createBetterAuth>;
export type AuthSession = AshAuth['$Infer']['Session']['session'];
export type AuthUser = AshAuth['$Infer']['Session']['user'];
