import { sql } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import { maxR1WritesPerRun } from '../agent/limits.js';
import type { RiskClass } from './types.js';

export const maxAutoBulkRows = 10;

export const agentApprovalActions = new Set([
	'catalog.archive_products',
	'staff.archive',
	'cash_account.archive'
]);

export const bulkRowActions = new Set(['catalog.import_products', 'catalog.import_suppliers']);

export const taintedVerbPattern =
	/\.(archive\w*|delete\w*|cancel|unlink|set_status|remove|import\w*)$/;

export const automationBlockedActions = new Set([
	'gmail.send',
	'whatsapp.send',
	'social_post.publish',
	'social_post.schedule'
]);

async function readRun(db: Database, runId: string) {
	const result = await db.execute<{ tainted: boolean; automation: boolean }>(sql`
		SELECT EXISTS (
			SELECT 1 FROM agent_runs p
			WHERE p.workspace_id = r.workspace_id
				AND (p.id = r.id OR p.thread_id = r.thread_id)
				AND (
					p.tainted_at IS NOT NULL OR EXISTS (
						SELECT 1 FROM agent_attachments a
						WHERE a.workspace_id = p.workspace_id AND a.run_id = p.id
							AND (a.mime LIKE 'text/%' OR a.mime LIKE 'image/%')
					)
				)
		) AS tainted, r.automation
		FROM agent_runs r WHERE r.id = ${runId}::uuid
	`);
	return result.rows[0] ?? { tainted: true, automation: true };
}

async function countR1Writes(db: Database, runId: string, idempotencyKey: string) {
	const result = await db.execute<{ count: number }>(sql`
		SELECT count(*)::int AS count FROM proposals
		WHERE run_id = ${runId}::uuid AND risk_class = 'R1' AND idempotency_key <> ${idempotencyKey}
	`);
	return result.rows[0]?.count ?? 0;
}

export async function escalateAgentRisk(input: {
	type: string;
	risk: RiskClass;
	params: unknown;
	runId: string | undefined;
	idempotencyKey: string;
	db: Database;
}): Promise<{ risk: RiskClass; reason: string | null; refusal?: string }> {
	const { type, risk, params, runId, idempotencyKey, db } = input;
	const run = runId ? await readRun(db, runId) : null;
	if (run?.automation) {
		if (automationBlockedActions.has(type)) {
			return {
				risk: 'R2',
				reason: null,
				refusal:
					'Run otomasi tidak boleh mengirim pesan atau menerbitkan ke pihak luar. Tulis drafnya di jawaban untuk pemilik.'
			};
		}
		return {
			risk: 'R2',
			reason: risk === 'R2' ? null : 'Disiapkan otomasi agen, jadi menunggu persetujuanmu.'
		};
	}
	if (risk === 'R2') return { risk, reason: null };
	if (agentApprovalActions.has(type)) {
		return { risk: 'R2', reason: 'Agen tidak menjalankan aksi ini sendiri; kamu yang memutuskan.' };
	}
	const rows = (params as { rows?: unknown } | null)?.rows;
	if (bulkRowActions.has(type) && Array.isArray(rows) && rows.length > maxAutoBulkRows) {
		return {
			risk: 'R2',
			reason: `Lebih dari ${maxAutoBulkRows} baris sekaligus, jadi menunggu persetujuanmu.`
		};
	}
	if (taintedVerbPattern.test(type) && run?.tainted) {
		return {
			risk: 'R2',
			reason:
				'Agen baru membaca email atau lampiran berkas di percakapan ini, jadi aksi ini menunggu persetujuanmu.'
		};
	}
	if (runId && (await countR1Writes(db, runId, idempotencyKey)) >= maxR1WritesPerRun) {
		return {
			risk,
			reason: null,
			refusal: 'Batas aksi otomatis per percakapan tercapai. Ajukan lagi di pesan berikutnya.'
		};
	}
	return { risk, reason: null };
}
