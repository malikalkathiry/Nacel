import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import {
	agentEvents,
	agentMessages,
	agentRuns,
	agentThreads,
	proposals,
	workspaces
} from '../db/schema.js';
import { circuitRemainingSeconds } from './enqueue.js';

const activeStatuses = ['antre', 'berjalan'];
const messageWindow = 50;
const proposalWindow = 20;

export async function chatState(db: Database, userId: string) {
	const [workspace] = await db.select({ agentPaused: workspaces.agentPaused }).from(workspaces);
	const circuitSeconds = await circuitRemainingSeconds(db);
	const [thread] = await db
		.select({ id: agentThreads.id })
		.from(agentThreads)
		.where(eq(agentThreads.userId, userId))
		.orderBy(desc(agentThreads.createdAt))
		.limit(1);
	const base = { agentPaused: workspace?.agentPaused ?? false, circuitSeconds };
	if (!thread) {
		return {
			...base,
			threadId: null,
			messages: [],
			attachments: [],
			run: null,
			liveText: '',
			proposals: []
		};
	}

	const messages = (
		await db
			.select({
				id: agentMessages.id,
				runId: agentMessages.runId,
				role: agentMessages.role,
				content: agentMessages.content,
				createdAt: agentMessages.createdAt
			})
			.from(agentMessages)
			.where(eq(agentMessages.threadId, thread.id))
			.orderBy(desc(agentMessages.createdAt))
			.limit(messageWindow)
	).reverse();

	const attachments = (
		await db.execute<{ run_id: string; name: string; mime: string }>(
			sql`SELECT run_id, name, mime FROM agent_attachments
				WHERE run_id IN (SELECT id FROM agent_runs WHERE thread_id = ${thread.id})
				ORDER BY created_at, id`
		)
	).rows.map((row) => ({ runId: row.run_id, name: row.name, mime: row.mime }));

	const [run] = await db
		.select({ id: agentRuns.id, status: agentRuns.status, errorCode: agentRuns.errorCode })
		.from(agentRuns)
		.where(eq(agentRuns.threadId, thread.id))
		.orderBy(desc(agentRuns.createdAt))
		.limit(1);

	let liveText = '';
	if (run && activeStatuses.includes(run.status)) {
		const chunks = await db
			.select({ payload: agentEvents.payload })
			.from(agentEvents)
			.where(and(eq(agentEvents.runId, run.id), eq(agentEvents.type, 'teks')))
			.orderBy(asc(agentEvents.seq));
		liveText = chunks.map((chunk) => (chunk.payload as { text?: string }).text ?? '').join('');
	}

	const threadRuns = db
		.select({ id: agentRuns.id })
		.from(agentRuns)
		.where(eq(agentRuns.threadId, thread.id));
	const linked = await db
		.select({
			id: proposals.id,
			riskClass: proposals.riskClass,
			status: proposals.status,
			summary: proposals.summary,
			impacts: proposals.impacts,
			payloadHash: proposals.payloadHash,
			error: proposals.error,
			expiresAt: proposals.expiresAt,
			createdAt: proposals.createdAt
		})
		.from(proposals)
		.where(inArray(proposals.runId, threadRuns))
		.orderBy(desc(proposals.createdAt))
		.limit(proposalWindow);

	return {
		...base,
		threadId: thread.id,
		messages,
		attachments,
		run,
		liveText,
		proposals: linked.map((row) => ({ ...row, impacts: row.impacts as string[] }))
	};
}
