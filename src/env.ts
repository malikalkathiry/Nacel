import { defineEnvVars } from '@sveltejs/kit/env';

export const variables = defineEnvVars({
	DATABASE_URL: { schema: (value) => value },
	DEMO_LOGIN_ENABLED: { schema: (value) => value === 'true' },
	RATE_LIMIT_PEPPER: { schema: (value) => value },
	AGENT_GLOBAL_ENABLED: { schema: (value) => value !== 'false' },
	AGENT_TOOL_KEY: { schema: (value) => value },
	AGENT_DAILY_LIMIT_WORKSPACE: { schema: (value) => Number(value) || 40 },
	AGENT_DAILY_LIMIT_GLOBAL: { schema: (value) => Number(value) || 300 },
	SECRETS_KEY: { schema: (value) => value },
	SECRETS_KEY_VERSION: { schema: (value) => value },
	SECRETS_PREVIOUS_KEYS: { schema: (value) => value },
	META_CLIENT_ID: { schema: (value) => value },
	META_CLIENT_SECRET: { schema: (value) => value },
	META_OAUTH_BASE_URL: { schema: (value) => value },
	INSTAGRAM_CLIENT_ID: { schema: (value) => value },
	INSTAGRAM_CLIENT_SECRET: { schema: (value) => value },
	INSTAGRAM_OAUTH_BASE_URL: { schema: (value) => value },
	THREADS_CLIENT_ID: { schema: (value) => value },
	THREADS_CLIENT_SECRET: { schema: (value) => value },
	THREADS_OAUTH_BASE_URL: { schema: (value) => value },
	TIKTOK_CLIENT_ID: { schema: (value) => value },
	TIKTOK_CLIENT_SECRET: { schema: (value) => value },
	TIKTOK_OAUTH_BASE_URL: { schema: (value) => value },
	MEDSOS_BROWSER_ENABLED: { schema: (value) => value === 'true' }
});
