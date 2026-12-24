import { sql } from 'drizzle-orm';
import type { Database } from '../db/context.js';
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
		SELECT (
			r.tainted_at IS NOT NULL OR EXISTS (
				SELECT 1 FROM agent_attachments a
				WHERE a.workspace_id = r.workspace_id AND a.run_id = r.id AND a.mime LIKE 'text/%'
			)
		) AS tainted, r.automation
		FROM agent_runs r WHERE r.id = ${runId}::uuid
	`);
	return result.rows[0] ?? { tainted: true, automation: true };
}

export async function escalateAgentRisk(input: {
	type: string;
	risk: RiskClass;
	params: unknown;
	runId: string | undefined;
	db: Database;
}): Promise<{ risk: RiskClass; reason: string | null; refusal?: string }> {
	const { type, risk, params, runId, db } = input;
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
	return { risk, reason: null };
}
