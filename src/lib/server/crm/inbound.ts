import { sql } from 'drizzle-orm';
import type pg from 'pg';
import { z } from 'zod';
import { channelKinds } from '../../contact-channels.js';
import { WorkspaceAccessError, withWorkspaceAsSystem } from '../db/context.js';
import { submitProposal } from '../gateway/service.js';

export const maxInboundBytes = 64 * 1024;

const inboundSchema = z
	.object({
		workspaceId: z.uuid(),
		channel: z.enum(channelKinds),
		peer: z.string().trim().min(1).max(200),
		peerName: z.string().trim().min(1).max(120).optional(),
		externalId: z.string().trim().min(1).max(200),
		body: z.string().trim().min(1).max(4000),
		occurredAt: z.iso.datetime({ offset: true }).optional()
	})
	.strict();

export type InboundResult =
	| { status: 200; body: { ok: true; duplicate: boolean; conversationId: string | null } }
	| { status: 400 | 404 | 422; body: { ok: false; error: string } };

export async function receiveInbound(pool: pg.Pool, input: unknown): Promise<InboundResult> {
	const parsed = inboundSchema.safeParse(input);
	if (!parsed.success) return { status: 400, body: { ok: false, error: 'Payload tidak valid' } };
	const { workspaceId, ...params } = parsed.data;
	const idempotencyKey = `inbound:${params.channel}:${params.externalId}`;
	let attempt;
	try {
		attempt = await withWorkspaceAsSystem(pool, workspaceId, async (db) => {
			const seen = await db.execute(
				sql`SELECT 1 FROM proposals WHERE idempotency_key = ${idempotencyKey} LIMIT 1`
			);
			const outcome = await submitProposal(
				db,
				{ workspaceId, actor: { type: 'system' } },
				{ actionType: 'crm_message.receive', params, idempotencyKey }
			);
			return { outcome, replayed: seen.rows.length > 0 };
		});
	} catch (error) {
		if (error instanceof WorkspaceAccessError)
			return { status: 404, body: { ok: false, error: 'Workspace tidak ditemukan' } };
		throw error;
	}
	const { outcome, replayed } = attempt;
	if (outcome.kind === 'rejected') {
		// Same external id with a different body is a provider resend or edit, not a new message.
		if (outcome.code === 'idempotency_conflict')
			return { status: 200, body: { ok: true, duplicate: true, conversationId: null } };
		return { status: 400, body: { ok: false, error: outcome.message } };
	}
	if (outcome.kind === 'failed') {
		return {
			status: 422,
			body: { ok: false, error: outcome.proposal.error ?? 'Pesan tidak bisa dicatat' }
		};
	}
	const result = outcome.proposal.result as {
		entityId?: string;
		after?: { duplicate?: boolean };
	} | null;
	return {
		status: 200,
		body: {
			ok: true,
			duplicate: replayed || (result?.after?.duplicate ?? false),
			conversationId: result?.entityId ?? null
		}
	};
}
