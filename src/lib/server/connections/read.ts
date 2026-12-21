import { and, desc, eq, isNull, like, sql } from 'drizzle-orm';
import {
	classifyWorkerHeartbeat,
	imapSecretKind,
	type ConnectorStatus
} from '../../connections/connectors.js';
import type { Database } from '../db/context.js';
import { listSocialChannels } from '../medsos/read.js';
import {
	cashAccounts,
	cashImportBatches,
	salesImportBatches,
	workspaceConnectors,
	workspaceMcpTokens,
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

export async function listWorkspaceConnectors(db: Database) {
	const [rows, secretKinds] = await Promise.all([
		db
			.select({
				id: workspaceConnectors.id,
				domain: workspaceConnectors.domain,
				connectorKey: workspaceConnectors.connectorKey,
				cashAccountId: workspaceConnectors.cashAccountId,
				accountName: cashAccounts.name,
				accountType: cashAccounts.accountType,
				accountNumberLast4: cashAccounts.accountNumberLast4,
				accountArchivedAt: cashAccounts.archivedAt,
				mailboxHint: workspaceConnectors.mailboxHint,
				senderFilter: workspaceConnectors.senderFilter,
				effectiveFrom: workspaceConnectors.effectiveFrom,
				status: workspaceConnectors.status,
				imapHost: workspaceConnectors.imapHost,
				imapPort: workspaceConnectors.imapPort,
				imapEmail: workspaceConnectors.imapEmail,
				imapSecure: workspaceConnectors.imapSecure,
				lastErrorReason: workspaceConnectors.lastErrorReason,
				lastSyncedAt: workspaceConnectors.lastSyncedAt,
				lastImportedCount: workspaceConnectors.lastImportedCount,
				lastSkippedCount: workspaceConnectors.lastSkippedCount,
				version: workspaceConnectors.version,
				updatedAt: workspaceConnectors.updatedAt
			})
			.from(workspaceConnectors)
			.innerJoin(
				cashAccounts,
				and(
					eq(cashAccounts.workspaceId, workspaceConnectors.workspaceId),
					eq(cashAccounts.id, workspaceConnectors.cashAccountId)
				)
			)
			.orderBy(desc(workspaceConnectors.updatedAt), desc(workspaceConnectors.createdAt)),
		db
			.select({ kind: workspaceSecrets.kind })
			.from(workspaceSecrets)
			.where(like(workspaceSecrets.kind, 'kas_imap:%'))
	]);

	const storedKinds = new Set(secretKinds.map((row) => row.kind));

	return rows.map((row) => ({
		...row,
		status: row.status as ConnectorStatus,
		hasMailboxPassword: storedKinds.has(imapSecretKind(row.id))
	}));
}

export async function listConnectionsOverview(db: Database) {
	const [
		health,
		connectors,
		activeAccounts,
		latestCashImports,
		latestSalesImports,
		channels,
		mcpTokens
	] = await Promise.all([
		readWorkerHealth(db),
		listWorkspaceConnectors(db),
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
			.orderBy(desc(salesImportBatches.createdAt))
			.limit(1),
		listSocialChannels(db),
		db
			.select({
				id: workspaceMcpTokens.id,
				label: workspaceMcpTokens.label,
				scope: workspaceMcpTokens.scope,
				tokenPrefix: workspaceMcpTokens.tokenPrefix,
				lastUsedAt: workspaceMcpTokens.lastUsedAt,
				revokedAt: workspaceMcpTokens.revokedAt,
				expiresAt: workspaceMcpTokens.expiresAt,
				createdAt: workspaceMcpTokens.createdAt
			})
			.from(workspaceMcpTokens)
			.orderBy(desc(workspaceMcpTokens.createdAt))
			.limit(20)
	]);

	return {
		health,
		connectors,
		cashAccounts: activeAccounts,
		latestCashImport: latestCashImports[0] ?? null,
		latestSalesImport: latestSalesImports[0] ?? null,
		channels,
		mcpTokens
	};
}
