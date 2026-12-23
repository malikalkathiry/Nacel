import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import { auditEvents, proposals, workspaces } from '../db/schema.js';
import { verifyAuditChain } from './audit.js';

const waitingNow = sql`${proposals.status} = 'menunggu' AND ${proposals.expiresAt} > now()`;
const stuckNow = sql`${proposals.status} = 'disetujui' AND ${proposals.updatedAt} < now() - interval '30 seconds'`;

export type PendingProposal = {
	id: string;
	proposerType: string;
	actionType: string;
	params: unknown;
	riskClass: string;
	summary: string;
	impacts: string[];
	payloadHash: string;
	createdAt: Date;
	expiresAt: Date;
};

export type StuckProposal = {
	id: string;
	proposerType: string;
	actionType: string;
	params: unknown;
	summary: string;
	impacts: string[];
	decidedAt: Date | null;
	expiresAt: Date;
};

export type RecentDecision = {
	id: string;
	summary: string;
	status: string;
	error: string | null;
	updatedAt: Date;
};

export type AuditRow = {
	seq: number;
	occurredAt: Date;
	actorType: string;
	eventType: string;
	summary: string | null;
};

export async function approvalsOverview(db: Database) {
	const pending = await db
		.select({
			id: proposals.id,
			proposerType: proposals.proposerType,
			actionType: proposals.actionType,
			params: proposals.params,
			riskClass: proposals.riskClass,
			summary: proposals.summary,
			impacts: proposals.impacts,
			payloadHash: proposals.payloadHash,
			createdAt: proposals.createdAt,
			expiresAt: proposals.expiresAt
		})
		.from(proposals)
		.where(waitingNow)
		.orderBy(proposals.createdAt);

	const stuck = await db
		.select({
			id: proposals.id,
			proposerType: proposals.proposerType,
			actionType: proposals.actionType,
			params: proposals.params,
			summary: proposals.summary,
			impacts: proposals.impacts,
			decidedAt: proposals.decidedAt,
			expiresAt: proposals.expiresAt
		})
		.from(proposals)
		.where(stuckNow)
		.orderBy(proposals.decidedAt);

	const expiredUnswept = sql`${proposals.status} = 'menunggu' AND ${proposals.expiresAt} <= now()`;
	const recent = await db
		.select({
			id: proposals.id,
			summary: proposals.summary,
			status: sql<string>`CASE WHEN ${expiredUnswept} THEN 'kedaluwarsa' ELSE ${proposals.status} END`,
			error: proposals.error,
			updatedAt:
				sql<Date>`CASE WHEN ${expiredUnswept} THEN ${proposals.expiresAt} ELSE ${proposals.updatedAt} END`.mapWith(
					proposals.updatedAt
				)
		})
		.from(proposals)
		.where(
			sql`${inArray(proposals.status, [
				'berhasil',
				'gagal',
				'ditolak',
				'kedaluwarsa',
				'digantikan',
				'dibatalkan'
			])} OR (${expiredUnswept})`
		)
		.orderBy(
			desc(
				sql`CASE WHEN ${expiredUnswept} THEN ${proposals.expiresAt} ELSE ${proposals.updatedAt} END`
			)
		)
		.limit(10);

	const [workspace] = await db.select({ agentPaused: workspaces.agentPaused }).from(workspaces);
	return {
		pending: pending.map((row) => ({ ...row, impacts: row.impacts as string[] })),
		stuck: stuck.map((row) => ({ ...row, impacts: row.impacts as string[] })),
		recent,
		agentPaused: workspace?.agentPaused ?? false
	};
}

export async function pendingApprovalCount(db: Database) {
	const [row] = await db
		.select({ total: sql<number>`count(*)::int` })
		.from(proposals)
		.where(sql`(${waitingNow}) OR (${stuckNow})`);
	return row?.total ?? 0;
}

export async function auditOverview(db: Database, limit = 100) {
	const events = await db
		.select({
			seq: auditEvents.seq,
			occurredAt: auditEvents.occurredAt,
			actorType: auditEvents.actorType,
			eventType: auditEvents.eventType,
			summary: proposals.summary
		})
		.from(auditEvents)
		.leftJoin(
			proposals,
			and(
				eq(proposals.workspaceId, auditEvents.workspaceId),
				eq(proposals.id, auditEvents.proposalId)
			)
		)
		.orderBy(desc(auditEvents.seq))
		.limit(limit);
	return { events: events satisfies AuditRow[], chain: await verifyAuditChain(db) };
}
