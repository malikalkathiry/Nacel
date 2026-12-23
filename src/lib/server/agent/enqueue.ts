import { sql } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import { lockWorkspace } from '../gateway/lock.js';
import { attachmentNoteRoom, promptMaxLength } from './limits.js';

export type EnqueueRefusal =
	| 'agent_paused'
	| 'circuit_open'
	| 'workspace_quota'
	| 'global_quota'
	| 'invalid_prompt'
	| 'thread_not_found'
	| 'forbidden'
	| 'run_active';

export type EnqueueResult =
	{ ok: true; runId: string; threadId: string } | { ok: false; reason: EnqueueRefusal };

const refusals: Record<string, EnqueueRefusal> = {
	NA101: 'agent_paused',
	NA102: 'circuit_open',
	NA103: 'workspace_quota',
	NA104: 'global_quota',
	NA105: 'invalid_prompt',
	NA106: 'thread_not_found',
	NA107: 'forbidden',
	'23505': 'run_active'
};

function sqlState(error: unknown) {
	let current: unknown = error;
	while (current && typeof current === 'object') {
		const code = (current as { code?: unknown }).code;
		if (typeof code === 'string') return code;
		current = (current as { cause?: unknown }).cause;
	}
	return undefined;
}

export async function enqueueRun(
	db: Database,
	input: {
		workspaceId: string;
		userId: string;
		threadId: string | null;
		prompt: string;
		workspaceDailyLimit: number;
		globalDailyLimit: number;
	}
): Promise<EnqueueResult> {
	await lockWorkspace(db, input.workspaceId, 'share');
	await db.execute(sql`SAVEPOINT enqueue_agent`);
	try {
		const result = await db.execute<{ run_id: string; thread_id: string }>(sql`
			SELECT run_id, thread_id FROM enqueue_agent_run(
				${input.userId}::uuid, ${input.threadId}::uuid, ${input.prompt},
				${input.workspaceDailyLimit}, ${input.globalDailyLimit}, ${promptMaxLength + attachmentNoteRoom}
			)
		`);
		await db.execute(sql`RELEASE SAVEPOINT enqueue_agent`);
		return { ok: true, runId: result.rows[0].run_id, threadId: result.rows[0].thread_id };
	} catch (error) {
		await db.execute(sql`ROLLBACK TO SAVEPOINT enqueue_agent`);
		const reason = refusals[sqlState(error) ?? ''];
		if (!reason) throw error;
		return { ok: false, reason };
	}
}

export async function cancelWorkspaceRuns(db: Database) {
	const result = await db.execute<{ count: number }>(
		sql`SELECT cancel_workspace_agent_runs() AS count`
	);
	return Number(result.rows[0].count);
}

export async function stopWorkspaceRuns(db: Database) {
	const result = await db.execute<{ count: number }>(
		sql`SELECT stop_workspace_agent_runs() AS count`
	);
	return Number(result.rows[0].count);
}

export async function circuitRemainingSeconds(db: Database) {
	const result = await db.execute<{ remaining: number }>(
		sql`SELECT agent_circuit_remaining() AS remaining`
	);
	return Number(result.rows[0].remaining);
}

let lastWakeAt = 0;

export function wakeWorker(url: string | undefined, force = false) {
	if (!url) return;
	const now = Date.now();
	if (!force && now - lastWakeAt < 15_000) return;
	lastWakeAt = now;
	void fetch(url, { method: 'GET', signal: AbortSignal.timeout(5_000) }).catch(() => {});
}
