import { dev } from '$app/env';
import {
	AGENT_DAILY_LIMIT_GLOBAL,
	AGENT_DAILY_LIMIT_WORKSPACE,
	AGENT_GLOBAL_ENABLED,
	AGENT_TOOL_KEY,
	DATABASE_URL,
	DEMO_LOGIN_ENABLED,
	RATE_LIMIT_PEPPER
} from '$app/env/private';

export const config = {
	get databaseUrl() {
		if (!DATABASE_URL) throw new Error('DATABASE_URL belum diisi');
		return DATABASE_URL;
	},
	demoLoginEnabled: DEMO_LOGIN_ENABLED,
	agentEnabled: AGENT_GLOBAL_ENABLED,
	agentDailyLimitWorkspace: AGENT_DAILY_LIMIT_WORKSPACE,
	agentDailyLimitGlobal: AGENT_DAILY_LIMIT_GLOBAL,
	get agentToolKey() {
		if (AGENT_TOOL_KEY) return AGENT_TOOL_KEY;
		if (!dev) throw new Error('AGENT_TOOL_KEY belum diisi');
		return 'dev-only-tool-key';
	},
	get rateLimitPepper() {
		if (RATE_LIMIT_PEPPER) return RATE_LIMIT_PEPPER;
		if (!dev) throw new Error('RATE_LIMIT_PEPPER belum diisi');
		return 'dev-only-pepper';
	}
};
