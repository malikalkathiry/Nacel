import { eq } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import { workspaces } from '../db/schema.js';

export async function lockWorkspace(db: Database, workspaceId: string, mode: 'share' | 'update') {
	const rows = await db
		.select({ agentPaused: workspaces.agentPaused })
		.from(workspaces)
		.where(eq(workspaces.id, workspaceId))
		.for(mode);
	if (!rows[0]) throw new Error('Workspace tidak ditemukan');
	return rows[0];
}
