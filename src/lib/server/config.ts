import { dev } from '$app/env';
import {
	AGENT_DAILY_LIMIT_GLOBAL,
	AGENT_DAILY_LIMIT_WORKSPACE,
	AGENT_GLOBAL_ENABLED,
	AGENT_TOOL_KEY,
	CRM_INBOUND_KEY,
	DATABASE_URL,
	DEMO_LOGIN_ENABLED,
	RATE_LIMIT_PEPPER,
	SECRETS_KEY,
	SECRETS_KEY_VERSION,
	SECRETS_PREVIOUS_KEYS,
	META_CLIENT_ID,
	META_CLIENT_SECRET,
	META_OAUTH_BASE_URL,
	INSTAGRAM_CLIENT_ID,
	INSTAGRAM_CLIENT_SECRET,
	INSTAGRAM_OAUTH_BASE_URL,
	THREADS_CLIENT_ID,
	THREADS_CLIENT_SECRET,
	THREADS_OAUTH_BASE_URL,
	TIKTOK_CLIENT_ID,
	TIKTOK_CLIENT_SECRET,
	TIKTOK_OAUTH_BASE_URL,
	COMPOSIO_API_KEY,
	COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID,
	COMPOSIO_FACEBOOK_AUTH_CONFIG_ID,
	COMPOSIO_GMAIL_AUTH_CONFIG_ID,
	COMPOSIO_CANVA_AUTH_CONFIG_ID,
	COMPOSIO_FIGMA_AUTH_CONFIG_ID,
	COMPOSIO_WHATSAPP_AUTH_CONFIG_ID,
	ZERNIO_API_KEY,
	WORKER_WAKE_URL,
	SHOPEE_PARTNER_ID,
	SHOPEE_PARTNER_KEY,
	TIKTOK_APP_KEY,
	TIKTOK_APP_SECRET,
	MARKETPLACE_PUBLIC_ORIGIN
} from '$app/env/private';
import { createSecretsKeyRingFromEnv } from './vault/crypto.js';

const devSecretsKey = Buffer.from('dev-only-secrets-key-32-bytes-00').toString('base64');

export const config = {
	get databaseUrl() {
		if (!DATABASE_URL) throw new Error('DATABASE_URL belum diisi');
		return DATABASE_URL;
	},
	demoLoginEnabled: DEMO_LOGIN_ENABLED,
	agentEnabled: AGENT_GLOBAL_ENABLED,
	agentDailyLimitWorkspace: AGENT_DAILY_LIMIT_WORKSPACE,
	agentDailyLimitGlobal: AGENT_DAILY_LIMIT_GLOBAL,
	workerWakeUrl: WORKER_WAKE_URL,
	get agentToolKey() {
		if (AGENT_TOOL_KEY) return AGENT_TOOL_KEY;
		if (!dev) throw new Error('AGENT_TOOL_KEY belum diisi');
		return 'dev-only-tool-key';
	},
	get crmInboundKey() {
		return CRM_INBOUND_KEY?.trim() || null;
	},
	get rateLimitPepper() {
		if (RATE_LIMIT_PEPPER) return RATE_LIMIT_PEPPER;
		if (!dev) throw new Error('RATE_LIMIT_PEPPER belum diisi');
		return 'dev-only-pepper';
	},
	get secretsKey() {
		if (SECRETS_KEY) return SECRETS_KEY;
		if (!dev) throw new Error('SECRETS_KEY belum diisi');
		return devSecretsKey;
	},
	get secretsKeyRing() {
		return createSecretsKeyRingFromEnv({
			SECRETS_KEY: this.secretsKey,
			SECRETS_KEY_VERSION,
			SECRETS_PREVIOUS_KEYS
		});
	},
	get oauthEnv() {
		return {
			META_CLIENT_ID,
			META_CLIENT_SECRET,
			META_OAUTH_BASE_URL,
			INSTAGRAM_CLIENT_ID,
			INSTAGRAM_CLIENT_SECRET,
			INSTAGRAM_OAUTH_BASE_URL,
			THREADS_CLIENT_ID,
			THREADS_CLIENT_SECRET,
			THREADS_OAUTH_BASE_URL,
			TIKTOK_CLIENT_ID,
			TIKTOK_CLIENT_SECRET,
			TIKTOK_OAUTH_BASE_URL,
			COMPOSIO_API_KEY,
			COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID,
			COMPOSIO_FACEBOOK_AUTH_CONFIG_ID,
			COMPOSIO_GMAIL_AUTH_CONFIG_ID,
			COMPOSIO_CANVA_AUTH_CONFIG_ID,
			COMPOSIO_FIGMA_AUTH_CONFIG_ID,
			COMPOSIO_WHATSAPP_AUTH_CONFIG_ID,
			ZERNIO_API_KEY
		};
	},
	get marketplaceEnv() {
		return {
			SHOPEE_PARTNER_ID,
			SHOPEE_PARTNER_KEY,
			TIKTOK_APP_KEY,
			TIKTOK_APP_SECRET,
			MARKETPLACE_PUBLIC_ORIGIN
		};
	},
	get composioGmailConfigured() {
		return Boolean(COMPOSIO_API_KEY?.trim() && COMPOSIO_GMAIL_AUTH_CONFIG_ID?.trim());
	},
	get composioCanvaConfigured() {
		return Boolean(COMPOSIO_API_KEY?.trim() && COMPOSIO_CANVA_AUTH_CONFIG_ID?.trim());
	},
	get composioFigmaConfigured() {
		return Boolean(COMPOSIO_API_KEY?.trim() && COMPOSIO_FIGMA_AUTH_CONFIG_ID?.trim());
	},
	get composioWhatsAppConfigured() {
		return Boolean(COMPOSIO_API_KEY?.trim() && COMPOSIO_WHATSAPP_AUTH_CONFIG_ID?.trim());
	},
	get composioApiConfigured() {
		return Boolean(COMPOSIO_API_KEY?.trim());
	}
};
