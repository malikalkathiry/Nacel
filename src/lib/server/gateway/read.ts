import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import { auditEvents, proposals, workspaces } from '../db/schema.js';
import { verifyAuditChain } from './audit.js';

export type PendingProposal = {
	id: string;
	proposerType: string;
	riskClass: string;
	summary: string;
	impacts: string[];
	payloadHash: string;
	createdAt: Date;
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
			riskClass: proposals.riskClass,
			summary: proposals.summary,
			impacts: proposals.impacts,
			payloadHash: proposals.payloadHash,
			createdAt: proposals.createdAt,
			expiresAt: proposals.expiresAt
		})
		.from(proposals)
		.where(sql`${proposals.status} = 'menunggu' AND ${proposals.expiresAt} > now()`)
		.orderBy(proposals.createdAt);

	const recent = await db
		.select({
			id: proposals.id,
			summary: proposals.summary,
			status: proposals.status,
			error: proposals.error,
			updatedAt: proposals.updatedAt
		})
		.from(proposals)
		.where(
			inArray(proposals.status, [
				'berhasil',
				'gagal',
				'ditolak',
				'kedaluwarsa',
				'digantikan',
				'dibatalkan'
			])
		)
		.orderBy(desc(proposals.updatedAt))
		.limit(10);

	const [workspace] = await db.select({ agentPaused: workspaces.agentPaused }).from(workspaces);
	return {
		pending: pending.map((row) => ({ ...row, impacts: row.impacts as string[] })),
		recent,
		agentPaused: workspace?.agentPaused ?? false
	};
}

export async function pendingApprovalCount(db: Database) {
	const [row] = await db
		.select({ total: sql<number>`count(*)::int` })
		.from(proposals)
		.where(sql`${proposals.status} = 'menunggu' AND ${proposals.expiresAt} > now()`);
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
