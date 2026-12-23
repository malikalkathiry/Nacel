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

export async function isRunTainted(db: Database, runId: string) {
	const result = await db.execute<{ tainted: boolean }>(sql`
		SELECT (
			r.tainted_at IS NOT NULL OR EXISTS (
				SELECT 1 FROM agent_attachments a
				WHERE a.workspace_id = r.workspace_id AND a.run_id = r.id AND a.mime LIKE 'text/%'
			)
		) AS tainted
		FROM agent_runs r WHERE r.id = ${runId}::uuid
	`);
	return result.rows[0]?.tainted ?? true;
}

export async function escalateAgentRisk(input: {
	type: string;
	risk: RiskClass;
	params: unknown;
	runId: string | undefined;
	db: Database;
}): Promise<{ risk: RiskClass; reason: string | null }> {
	const { type, risk, params, runId, db } = input;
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
	if (taintedVerbPattern.test(type) && runId && (await isRunTainted(db, runId))) {
		return {
			risk: 'R2',
			reason:
				'Agen baru membaca email atau lampiran berkas di percakapan ini, jadi aksi ini menunggu persetujuanmu.'
		};
	}
	return { risk, reason: null };
}
