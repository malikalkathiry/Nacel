import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import { agentEvents, agentMessages, agentRuns, proposals, workspaces } from '../db/schema.js';
import { circuitRemainingSeconds } from './enqueue.js';

const activeStatuses = ['antre', 'berjalan'];
const messageWindow = 50;
const proposalWindow = 20;

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const threadListSize = 30;

export async function chatState(db: Database, userId: string, requestedThreadId?: string | null) {
	const [workspace] = await db.select({ agentPaused: workspaces.agentPaused }).from(workspaces);
	const circuitSeconds = await circuitRemainingSeconds(db);
	const threads = (
		await db.execute<{ id: string; title: string | null; kind: string; created_at: Date }>(
			sql`SELECT t.id, t.kind, COALESCE(t.title, (
					SELECT m.content FROM agent_messages m
					WHERE m.thread_id = t.id AND m.role = 'user'
					ORDER BY m.created_at LIMIT 1
				)) AS title, t.created_at
				FROM agent_threads t WHERE t.user_id = ${userId}::uuid AND t.hidden_at IS NULL
				ORDER BY t.kind = 'otomasi' DESC, t.created_at DESC LIMIT ${threadListSize}`
		)
	).rows.map((row) => ({
		id: row.id,
		title: (row.title ?? '').slice(0, 80),
		automation: row.kind === 'otomasi',
		createdAt: row.created_at
	}));
	const wanted =
		requestedThreadId && uuidPattern.test(requestedThreadId)
			? threads.find((item) => item.id === requestedThreadId)
			: undefined;
	const thread = wanted ?? threads.find((item) => !item.automation) ?? threads[0];
	const base = { agentPaused: workspace?.agentPaused ?? false, circuitSeconds, threads };
	if (!thread) {
		return {
			...base,
			threadId: null,
			messages: [],
			attachments: [],
			run: null,
			liveText: '',
			activeTool: null,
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
	const hasAssistantReply = run
		? messages.some((m) => m.runId === run.id && m.role === 'assistant')
		: false;
	if (
		run &&
		(activeStatuses.includes(run.status) ||
			((run.status === 'gagal' || run.status === 'dihentikan') && !hasAssistantReply))
	) {
		const chunks = await db
			.select({ payload: agentEvents.payload })
			.from(agentEvents)
			.where(and(eq(agentEvents.runId, run.id), eq(agentEvents.type, 'teks')))
			.orderBy(asc(agentEvents.seq));
		liveText = chunks.map((chunk) => (chunk.payload as { text?: string }).text ?? '').join('');
	}

	let activeTool: string | null = null;
	if (run && activeStatuses.includes(run.status)) {
		const [lastTool] = await db
			.select({ payload: agentEvents.payload })
			.from(agentEvents)
			.where(and(eq(agentEvents.runId, run.id), eq(agentEvents.type, 'tool')))
			.orderBy(desc(agentEvents.seq))
			.limit(1);
		activeTool = (lastTool?.payload as { tool?: string } | undefined)?.tool ?? null;
	}

	const threadRuns = db
		.select({ id: agentRuns.id })
		.from(agentRuns)
		.where(eq(agentRuns.threadId, thread.id));
	const linked = await db
		.select({
			id: proposals.id,
			runId: proposals.runId,
			actionType: proposals.actionType,
			params: sql<unknown>`CASE WHEN ${proposals.status} = 'menunggu' THEN ${proposals.params} END`,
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
		activeTool,
		proposals: linked.map((row) => ({ ...row, impacts: row.impacts as string[] }))
	};
}
