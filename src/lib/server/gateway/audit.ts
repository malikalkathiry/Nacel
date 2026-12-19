import { sql } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import type { Actor } from './types.js';

export type AuditEventType =
	| 'usulan_dibuat'
	| 'disetujui_kebijakan'
	| 'disetujui'
	| 'ditolak'
	| 'kedaluwarsa'
	| 'digantikan'
	| 'dibatalkan'
	| 'dieksekusi'
	| 'gagal'
	| 'jeda_agen'
	| 'lanjut_agen'
	| 'percobaan_ditolak';

export type AuditEntry = {
	actor: Actor;
	eventType: AuditEventType;
	entityType?: string | null;
	entityId?: string | null;
	proposalId?: string | null;
	before?: unknown;
	after?: unknown;
};

function actorId(actor: Actor) {
	return actor.type === 'system' ? null : actor.id;
}

export async function appendAudit(db: Database, entry: AuditEntry) {
	await db.execute(sql`
		SELECT append_audit(
			${entry.actor.type}, ${actorId(entry.actor)}::uuid, ${entry.eventType},
			${entry.entityType ?? null}, ${entry.entityId ?? null}::uuid, ${entry.proposalId ?? null}::uuid,
			${entry.before === undefined ? null : JSON.stringify(entry.before)}::jsonb,
			${entry.after === undefined ? null : JSON.stringify(entry.after)}::jsonb
		)
	`);
}

export async function verifyAuditChain(db: Database) {
	const result = await db.execute<{ valid: boolean; checked: string; broken_seq: string | null }>(
		sql`SELECT valid, checked, broken_seq FROM verify_audit_chain()`
	);
	const row = result.rows[0];
	return {
		valid: row.valid,
		checked: Number(row.checked),
		brokenSeq: row.broken_seq === null ? null : Number(row.broken_seq)
	};
}
