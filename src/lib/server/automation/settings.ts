import { sql } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import { automationSettings } from '../db/schema.js';

const fields = {
	lowStock: automationSettings.lowStock,
	newOrder: automationSettings.newOrder,
	newLead: automationSettings.newLead,
	postFailed: automationSettings.postFailed,
	dailyDigest: automationSettings.dailyDigest,
	weeklyDigest: automationSettings.weeklyDigest,
	digestHour: automationSettings.digestHour
};

export const defaultAutomationSettings = {
	lowStock: false,
	newOrder: false,
	newLead: false,
	postFailed: false,
	dailyDigest: false,
	weeklyDigest: false,
	digestHour: 7
};

export type AutomationSettings = typeof defaultAutomationSettings;

export async function readAutomationSettings(db: Database): Promise<AutomationSettings> {
	const [row] = await db.select(fields).from(automationSettings);
	return row ?? defaultAutomationSettings;
}

export async function saveAutomationSettings(
	db: Database,
	workspaceId: string,
	settings: AutomationSettings
) {
	await db
		.insert(automationSettings)
		.values({ workspaceId, ...settings })
		.onConflictDoUpdate({
			target: automationSettings.workspaceId,
			set: { ...settings, updatedAt: sql`now()` }
		});
}
