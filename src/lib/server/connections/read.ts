import { desc, eq, isNull, ne, sql } from 'drizzle-orm';
import { classifyWorkerHeartbeat } from '../../connections/connectors.js';
import type { Database } from '../db/context.js';
import { listSocialChannels } from '../medsos/read.js';
import {
	cashAccounts,
	cashImportBatches,
	salesImportBatches,
	workspaceSecrets,
	workspaces
} from '../db/schema.js';

export type WorkerHeartbeatSummary = {
	workerId: string | null;
	workerState: ReturnType<typeof classifyWorkerHeartbeat>['workerState'];
	workerOnline: boolean;
	ageSeconds: number | null;
	lastSeenAt: Date | null;
	hermesState: ReturnType<typeof classifyWorkerHeartbeat>['hermesState'];
	hermesOk: boolean;
	lastErrorCode: string | null;
	hermesCheckedAt: Date | null;
	agentPaused: boolean;
	circuitSeconds: number;
};

export async function readWorkerHealth(db: Database): Promise<WorkerHeartbeatSummary> {
	const [hbRes, circuitRes, workspaceRows] = await Promise.all([
		db.execute<{
			worker_id: string;
			hermes_ok: boolean;
			last_error_code: string | null;
			last_seen_at: Date;
			hermes_checked_at: Date;
		}>(
			sql`SELECT worker_id, hermes_ok, last_error_code, last_seen_at, hermes_checked_at FROM latest_worker_heartbeat()`
		),
		db.execute<{ seconds: number }>(sql`SELECT agent_circuit_remaining() AS seconds`),
		db.select({ agentPaused: workspaces.agentPaused }).from(workspaces)
	]);

	const row = hbRes.rows[0] ?? null;
	const classified = classifyWorkerHeartbeat(
		row
			? {
					lastSeenAt: new Date(row.last_seen_at),
					hermesOk: row.hermes_ok,
					lastErrorCode: row.last_error_code
				}
			: null
	);

	return {
		workerId: row?.worker_id ?? null,
		workerState: classified.workerState,
		workerOnline: classified.workerOnline,
		ageSeconds: classified.ageSeconds,
		lastSeenAt: row ? new Date(row.last_seen_at) : null,
		hermesState: classified.hermesState,
		hermesOk: classified.hermesOk,
		lastErrorCode: row?.last_error_code ?? null,
		hermesCheckedAt: row ? new Date(row.hermes_checked_at) : null,
		agentPaused: workspaceRows[0]?.agentPaused ?? false,
		circuitSeconds: Number(circuitRes.rows[0]?.seconds ?? 0)
	};
}

export async function listConnectionsOverview(db: Database) {
	const [
		health,
		gmailSecrets,
		canvaSecrets,
		figmaSecrets,
		whatsappSecrets,
		activeAccounts,
		latestCashImports,
		latestSalesImports,
		channels
	] = await Promise.all([
		readWorkerHealth(db),
		db
			.select({ label: workspaceSecrets.label })
			.from(workspaceSecrets)
			.where(eq(workspaceSecrets.kind, 'kas_gmail_composio'))
			.limit(1),
		db
			.select({ label: workspaceSecrets.label })
			.from(workspaceSecrets)
			.where(eq(workspaceSecrets.kind, 'studio_canva_composio'))
			.limit(1),
		db
			.select({ label: workspaceSecrets.label })
			.from(workspaceSecrets)
			.where(eq(workspaceSecrets.kind, 'studio_figma_composio'))
			.limit(1),
		db
			.select({ label: workspaceSecrets.label })
			.from(workspaceSecrets)
			.where(eq(workspaceSecrets.kind, 'crm_whatsapp_composio'))
			.limit(1),
		db
			.select({
				id: cashAccounts.id,
				name: cashAccounts.name,
				accountType: cashAccounts.accountType,
				accountNumberLast4: cashAccounts.accountNumberLast4
			})
			.from(cashAccounts)
			.where(isNull(cashAccounts.archivedAt))
			.orderBy(cashAccounts.name),
		db
			.select({
				fileName: cashImportBatches.fileName,
				status: cashImportBatches.status,
				importedCount: cashImportBatches.importedCount,
				createdAt: cashImportBatches.createdAt
			})
			.from(cashImportBatches)
			.where(ne(cashImportBatches.status, 'dibatalkan'))
			.orderBy(desc(cashImportBatches.createdAt))
			.limit(1),
		db
			.select({
				channel: salesImportBatches.channel,
				fileName: salesImportBatches.fileName,
				status: salesImportBatches.status,
				importedOrders: salesImportBatches.importedOrders,
				createdAt: salesImportBatches.createdAt
			})
			.from(salesImportBatches)
			.where(ne(salesImportBatches.status, 'dibatalkan'))
			.orderBy(desc(salesImportBatches.createdAt))
			.limit(1),
		listSocialChannels(db)
	]);

	const gmailSecret = gmailSecrets[0] ?? null;
	const canvaSecret = canvaSecrets[0] ?? null;
	const figmaSecret = figmaSecrets[0] ?? null;
	const whatsappSecret = whatsappSecrets[0] ?? null;

	return {
		health,
		gmailConnected: Boolean(gmailSecret),
		gmailLabel: gmailSecret?.label ?? null,
		canvaConnected: Boolean(canvaSecret),
		canvaLabel: canvaSecret?.label ?? null,
		figmaConnected: Boolean(figmaSecret),
		figmaLabel: figmaSecret?.label ?? null,
		whatsappConnected: Boolean(whatsappSecret),
		whatsappLabel: whatsappSecret?.label ?? null,
		cashAccounts: activeAccounts,
		latestCashImport: latestCashImports[0] ?? null,
		latestSalesImport: latestSalesImports[0] ?? null,
		channels
	};
}
