import { and, eq, sql } from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import type { Database } from '../db/context.js';
import {
	cashAccounts,
	cashCategories,
	cashImportBatches,
	cashReconciliations,
	cashTransactions,
	channelListings,
	contactIdentities,
	marketplaceShops,
	contacts,
	crmConversations,
	crmTasks,
	deals,
	organizations,
	posters,
	products,
	proposals,
	purchaseOrders,
	salesImportBatches,
	salesOrders,
	shiftAssignments,
	shiftTypes,
	socialChannels,
	socialPosts,
	staffMembers,
	workspaces
} from '../db/schema.js';
import { cancelWorkspaceRuns } from '../agent/enqueue.js';
import { escalateAgentRisk } from './agent-risk.js';
import { appendAudit } from './audit.js';
import { lockWorkspace } from './lock.js';
import { payloadHash, policyVersion, requestHash } from './canonical.js';
import { findAction, forbiddenActions, registeredActionTypes } from './registry.js';
import { suggestActionTypes } from './suggest.js';
import {
	ActionError,
	type Actor,
	type BaseTarget,
	type GatewayOutcome,
	type ProposalStatus,
	type ProposalView,
	type RejectionCode
} from './types.js';

export type GatewayContext = { workspaceId: string; actor: Actor };
export type SubmitInput = {
	actionType: string;
	params: unknown;
	idempotencyKey: string;
	mode?: 'propose' | 'direct';
	runId?: string;
};
export type DecisionInput = {
	proposalId: string;
	decision: 'setuju' | 'tolak';
	payloadHash: string;
	reason?: string;
};
export type WithWorkspace = <T>(work: (db: Database) => Promise<T>) => Promise<T>;

type ProposalRow = typeof proposals.$inferSelect;

const versionTables = {
	products,
	contacts,
	organizations,
	purchase_orders: purchaseOrders,
	posters,
	deals,
	staff_members: staffMembers,
	shift_types: shiftTypes,
	shift_assignments: shiftAssignments,
	sales_orders: salesOrders,
	sales_import_batches: salesImportBatches,
	contact_identities: contactIdentities,
	channel_listings: channelListings,
	cash_accounts: cashAccounts,
	cash_categories: cashCategories,
	cash_transactions: cashTransactions,
	cash_import_batches: cashImportBatches,
	cash_reconciliations: cashReconciliations,
	social_channels: socialChannels,
	social_posts: socialPosts,
	crm_tasks: crmTasks,
	crm_conversations: crmConversations,
	marketplace_shops: marketplaceShops
};

const duplicateMessages: Record<string, string> = {
	products_sku_key: 'SKU ini sudah dipakai produk lain. Pakai SKU yang berbeda.',
	stock_locations_name_key: 'Nama lokasi ini sudah ada. Pakai nama yang berbeda.',
	suppliers_name_key: 'Nama pemasok ini sudah ada. Pakai nama yang berbeda.'
};

function failureMessage(error: unknown) {
	if (error instanceof ActionError) return error.message;
	const pg = (error as { cause?: unknown })?.cause ?? error;
	const { code, constraint } = (pg ?? {}) as { code?: string; constraint?: string };
	if (code !== '23505') return 'Aksi gagal dijalankan';
	return (
		duplicateMessages[constraint ?? ''] ?? 'Data dengan isi yang sama sudah ada. Ubah isiannya.'
	);
}

function reject(code: RejectionCode, message: string, fields?: string[]): GatewayOutcome {
	return { kind: 'rejected', code, message, ...(fields ? { fields } : {}) };
}

function toView(row: ProposalRow): ProposalView {
	return {
		id: row.id,
		proposerType: row.proposerType,
		actionType: row.actionType,
		riskClass: row.riskClass,
		summary: row.summary,
		impacts: row.impacts as string[],
		status: row.status as ProposalStatus,
		payloadHash: row.payloadHash,
		expiresAt: row.expiresAt,
		createdAt: row.createdAt,
		decidedAt: row.decidedAt,
		decisionReason: row.decisionReason,
		executedAt: row.executedAt,
		result: row.result,
		error: row.error
	};
}

function outcomeFor(row: ProposalRow): GatewayOutcome {
	const proposal = toView(row);
	switch (row.status) {
		case 'berhasil':
			return { kind: 'executed', proposal };
		case 'gagal':
			return { kind: 'failed', proposal };
		case 'menunggu':
			return { kind: 'pending', proposal };
		case 'ditolak':
			return { kind: 'declined', proposal };
		default:
			return { kind: 'approved', proposal };
	}
}

function proposerOf(row: ProposalRow): Actor {
	if (row.proposerType === 'system') return { type: 'system' };
	if (row.proposerType === 'user') return { type: 'user', id: row.proposerId! };
	return { type: 'agent', id: row.proposerId };
}

async function readVersions(db: Database, workspaceId: string, targets: BaseTarget[]) {
	const versions: Record<string, number> = {};
	for (const target of targets) {
		const table = versionTables[target.table];
		const rows = await db
			.select({ version: table.version })
			.from(table)
			.where(and(eq(table.workspaceId, workspaceId), eq(table.id, target.id)))
			.for('update');
		if (!rows[0]) return null;
		versions[`${target.table}:${target.id}`] = rows[0].version;
	}
	return versions;
}

async function loadProposal(db: Database, proposalId: string) {
	const rows = await db
		.select({
			row: proposals,
			expired: sql<boolean>`${proposals.expiresAt} <= now()`
		})
		.from(proposals)
		.where(eq(proposals.id, proposalId))
		.for('update');
	return rows[0] ?? null;
}

async function transition(
	db: Database,
	row: ProposalRow,
	changes: PgUpdateSetSource<typeof proposals> & { status: ProposalStatus }
) {
	const [updated] = await db
		.update(proposals)
		.set({ ...changes, updatedAt: sql`now()` })
		.where(and(eq(proposals.workspaceId, row.workspaceId), eq(proposals.id, row.id)))
		.returning();
	return updated;
}

async function logAttempt(
	db: Database,
	context: GatewayContext,
	actionType: string,
	code: RejectionCode
) {
	await appendAudit(db, {
		actor: context.actor,
		eventType: 'percobaan_ditolak',
		after: { actionType, code }
	});
}

export async function submitProposal(
	db: Database,
	context: GatewayContext,
	input: SubmitInput
): Promise<GatewayOutcome> {
	const { workspaceId, actor } = context;
	const workspace = await lockWorkspace(db, workspaceId, 'share');

	if (actor.type === 'agent' && workspace.agentPaused) {
		await logAttempt(db, context, input.actionType, 'agent_paused');
		return reject('agent_paused', 'Agen sedang dijeda. Lanjutkan agen untuk mengirim usulan.');
	}

	const definition = findAction(input.actionType);
	if (forbiddenActions.has(input.actionType)) {
		await logAttempt(db, context, input.actionType, 'forbidden_action');
		return reject('forbidden_action', 'Aksi ini tidak diizinkan di Nacel.');
	}
	if (!definition) {
		await logAttempt(db, context, input.actionType, 'unknown_action');
		const allowed = registeredActionTypes().filter((type) => {
			const candidate = findAction(type);
			return (
				actor.type === 'user' ||
				!candidate?.userOnly ||
				(candidate.allowSystem && actor.type === 'system')
			);
		});
		const suggestions = suggestActionTypes(input.actionType, allowed);
		return reject(
			'unknown_action',
			suggestions.length
				? `Aksi tidak dikenal. Mungkin maksudmu: ${suggestions.join(', ')}.`
				: 'Aksi tidak dikenal.'
		);
	}
	if (
		definition.userOnly &&
		actor.type !== 'user' &&
		!(definition.allowSystem && actor.type === 'system')
	) {
		await logAttempt(db, context, input.actionType, 'forbidden');
		return reject('forbidden', 'Aksi ini hanya bisa dijalankan langsung oleh pengguna.');
	}
	if (input.mode === 'direct' && actor.type !== 'user') {
		return reject('forbidden', 'Hanya pengguna yang bisa menjalankan aksi langsung.');
	}

	const parsed = definition.parse(input.params);
	if (!parsed.success) return reject('invalid_params', 'Isian belum sesuai.', parsed.fields);

	const targets = definition.resolveBaseTargets
		? await definition.resolveBaseTargets(parsed.data, db)
		: (definition.baseTargets?.(parsed.data) ?? []);
	const baseVersions = await readVersions(db, workspaceId, targets);
	if (!baseVersions) return reject('not_found', 'Data yang dituju tidak ditemukan.');

	const request = requestHash({ workspaceId, actionType: definition.type, params: parsed.data });
	const payload = payloadHash({
		workspaceId,
		actionType: definition.type,
		params: parsed.data,
		baseVersions,
		policyVersion
	});
	const described = await definition.describe(parsed.data, db);
	const direct = input.mode === 'direct';
	const baseRisk = definition.resolveRisk
		? await definition.resolveRisk(parsed.data, db, actor)
		: (definition.riskFor?.(parsed.data) ?? definition.risk);
	const { risk, reason, refusal } =
		direct || actor.type !== 'agent'
			? { risk: baseRisk, reason: null, refusal: undefined }
			: await escalateAgentRisk({
					type: definition.type,
					risk: baseRisk,
					params: parsed.data,
					runId: input.runId,
					idempotencyKey: input.idempotencyKey,
					db
				});
	if (refusal) {
		await logAttempt(db, context, input.actionType, 'forbidden');
		return reject('forbidden', refusal);
	}
	const status: ProposalStatus = direct
		? 'disetujui'
		: risk === 'R1'
			? 'disetujui_kebijakan'
			: 'menunggu';

	const inserted = await db
		.insert(proposals)
		.values({
			workspaceId,
			proposerType: actor.type,
			proposerId: actor.type === 'system' ? null : actor.id,
			actionType: definition.type,
			riskClass: risk,
			params: parsed.data,
			policyVersion,
			requestHash: request,
			payloadHash: payload,
			baseVersions,
			summary: described.summary,
			impacts: reason ? [...described.impacts, reason] : described.impacts,
			status,
			runId: input.runId ?? null,
			expiresAt: sql`now() + interval '24 hours'`,
			idempotencyKey: input.idempotencyKey,
			...(direct && actor.type === 'user'
				? { decidedBy: actor.id, decidedAt: sql`now()`, approvedPayloadHash: payload }
				: {})
		})
		.onConflictDoNothing({ target: [proposals.workspaceId, proposals.idempotencyKey] })
		.returning();

	if (!inserted[0]) {
		const existing = await db
			.select()
			.from(proposals)
			.where(
				and(
					eq(proposals.workspaceId, workspaceId),
					eq(proposals.idempotencyKey, input.idempotencyKey)
				)
			);
		if (!existing[0] || existing[0].requestHash !== request) {
			return reject(
				'idempotency_conflict',
				'Kunci idempotensi sudah dipakai untuk isi yang berbeda.'
			);
		}
		return outcomeFor(existing[0]);
	}

	const row = inserted[0];
	await appendAudit(db, {
		actor,
		eventType: 'usulan_dibuat',
		entityType: 'proposal',
		entityId: row.id,
		proposalId: row.id,
		after: { actionType: row.actionType, riskClass: row.riskClass, summary: row.summary }
	});
	if (status === 'disetujui_kebijakan') {
		await appendAudit(db, {
			actor: { type: 'system' },
			eventType: 'disetujui_kebijakan',
			entityType: 'proposal',
			entityId: row.id,
			proposalId: row.id
		});
	}
	if (direct) {
		await appendAudit(db, {
			actor,
			eventType: 'disetujui',
			entityType: 'proposal',
			entityId: row.id,
			proposalId: row.id,
			after: { cara: 'langsung oleh pengguna' }
		});
	}
	if (status === 'menunggu') return { kind: 'pending', proposal: toView(row) };
	return executeProposal(db, context, row.id);
}

export async function decideProposal(
	db: Database,
	context: GatewayContext,
	input: DecisionInput
): Promise<GatewayOutcome> {
	const { workspaceId, actor } = context;
	if (actor.type !== 'user')
		return reject('forbidden', 'Hanya pengguna yang bisa memutuskan usulan.');
	const workspace = await lockWorkspace(db, workspaceId, 'share');
	const loaded = await loadProposal(db, input.proposalId);
	if (!loaded) return reject('not_found', 'Usulan tidak ditemukan.');
	const { row, expired } = loaded;
	if (row.status !== 'menunggu') return reject('bad_state', 'Usulan ini sudah diputuskan.');

	if (expired) {
		await transition(db, row, { status: 'kedaluwarsa' });
		await appendAudit(db, {
			actor: { type: 'system' },
			eventType: 'kedaluwarsa',
			entityType: 'proposal',
			entityId: row.id,
			proposalId: row.id
		});
		return reject('expired', 'Usulan sudah kedaluwarsa.');
	}
	if (input.payloadHash !== row.payloadHash) {
		return reject('hash_mismatch', 'Isi usulan berubah sejak ditampilkan. Muat ulang halaman.');
	}

	if (input.decision === 'tolak') {
		const updated = await transition(db, row, {
			status: 'ditolak',
			decidedAt: sql`now()`,
			decidedBy: actor.id,
			decisionReason: input.reason?.slice(0, 300) ?? null
		});
		await appendAudit(db, {
			actor,
			eventType: 'ditolak',
			entityType: 'proposal',
			entityId: row.id,
			proposalId: row.id,
			after: { alasan: input.reason?.slice(0, 300) ?? null }
		});
		return { kind: 'declined', proposal: toView(updated) };
	}

	if (row.proposerType === 'agent' && workspace.agentPaused) {
		return reject('agent_paused', 'Agen sedang dijeda. Lanjutkan agen sebelum menyetujui.');
	}
	const updated = await transition(db, row, {
		status: 'disetujui',
		decidedAt: sql`now()`,
		decidedBy: actor.id,
		approvedPayloadHash: row.payloadHash
	});
	await appendAudit(db, {
		actor,
		eventType: 'disetujui',
		entityType: 'proposal',
		entityId: row.id,
		proposalId: row.id
	});
	return { kind: 'approved', proposal: toView(updated) };
}

export async function executeProposal(
	db: Database,
	context: GatewayContext,
	proposalId: string
): Promise<GatewayOutcome> {
	const { workspaceId } = context;
	await lockWorkspace(db, workspaceId, 'share');
	const loaded = await loadProposal(db, proposalId);
	if (!loaded) return reject('not_found', 'Usulan tidak ditemukan.');
	const { row, expired } = loaded;

	if (row.status === 'berhasil' || row.status === 'gagal') return outcomeFor(row);
	if (row.status !== 'disetujui' && row.status !== 'disetujui_kebijakan') {
		return reject('bad_state', 'Usulan ini belum disetujui.');
	}

	if (expired) {
		await transition(db, row, { status: 'kedaluwarsa' });
		await appendAudit(db, {
			actor: { type: 'system' },
			eventType: 'kedaluwarsa',
			entityType: 'proposal',
			entityId: row.id,
			proposalId: row.id
		});
		return reject('expired', 'Usulan sudah kedaluwarsa.');
	}

	const definition = findAction(row.actionType);
	const parsed = definition?.parse(row.params);
	const expectedHash = row.approvedPayloadHash ?? row.payloadHash;
	const actualHash = payloadHash({
		workspaceId,
		actionType: row.actionType,
		params: row.params,
		baseVersions: row.baseVersions as Record<string, number>,
		policyVersion: row.policyVersion
	});

	if (!definition || !parsed?.success || actualHash !== expectedHash) {
		await transition(db, row, {
			status: 'gagal',
			executedAt: sql`now()`,
			error: 'Isi usulan tidak cocok dengan yang disetujui'
		});
		await appendAudit(db, {
			actor: { type: 'system' },
			eventType: 'gagal',
			entityType: 'proposal',
			entityId: row.id,
			proposalId: row.id,
			after: { alasan: 'hash_tidak_cocok' }
		});
		return reject('hash_mismatch', 'Isi usulan tidak cocok dengan yang disetujui.');
	}

	const currentTargets = definition.resolveBaseTargets
		? await definition.resolveBaseTargets(parsed.data, db)
		: (definition.baseTargets?.(parsed.data) ?? []);
	const currentVersions = await readVersions(db, workspaceId, currentTargets);
	const recorded = row.baseVersions as Record<string, number>;
	const stale =
		!currentVersions ||
		Object.keys(recorded).length !== Object.keys(currentVersions).length ||
		Object.entries(recorded).some(([key, version]) => currentVersions[key] !== version);
	if (stale) {
		await transition(db, row, { status: 'digantikan' });
		await appendAudit(db, {
			actor: { type: 'system' },
			eventType: 'digantikan',
			entityType: 'proposal',
			entityId: row.id,
			proposalId: row.id
		});
		return reject(
			'stale',
			'Data berubah sejak usulan dibuat, jadi usulan ini digantikan. Minta agen membuat usulan baru.'
		);
	}

	const proposer = proposerOf(row);
	await db.execute(sql`SAVEPOINT gateway_action`);
	try {
		const result = await definition.execute(db, parsed.data, {
			workspaceId,
			actor: proposer,
			proposalId: row.id
		});
		await db.execute(sql`RELEASE SAVEPOINT gateway_action`);
		const updated = await transition(db, row, {
			status: 'berhasil',
			executedAt: sql`now()`,
			result: { entityType: result.entityType, entityId: result.entityId, after: result.after }
		});
		await appendAudit(db, {
			actor: proposer,
			eventType: 'dieksekusi',
			entityType: result.entityType,
			entityId: result.entityId,
			proposalId: row.id,
			before: result.before,
			after: result.after
		});
		return { kind: 'executed', proposal: toView(updated) };
	} catch (error) {
		await db.execute(sql`ROLLBACK TO SAVEPOINT gateway_action`);
		const message = failureMessage(error);
		const updated = await transition(db, row, {
			status: 'gagal',
			executedAt: sql`now()`,
			error: message
		});
		await appendAudit(db, {
			actor: proposer,
			eventType: 'gagal',
			entityType: 'proposal',
			entityId: row.id,
			proposalId: row.id,
			after: { alasan: message }
		});
		return { kind: 'failed', proposal: toView(updated) };
	}
}

export async function retryProposal(
	db: Database,
	context: GatewayContext,
	proposalId: string
): Promise<GatewayOutcome> {
	if (context.actor.type !== 'user')
		return reject('forbidden', 'Hanya pengguna yang bisa menjalankan ulang usulan.');
	const workspace = await lockWorkspace(db, context.workspaceId, 'share');
	const loaded = await loadProposal(db, proposalId);
	if (!loaded) return reject('not_found', 'Usulan tidak ditemukan.');
	if (loaded.row.status !== 'disetujui') {
		return reject('bad_state', 'Usulan ini tidak perlu dijalankan ulang.');
	}
	if (loaded.row.proposerType === 'agent' && workspace.agentPaused) {
		return reject('agent_paused', 'Agen sedang dijeda. Lanjutkan agen sebelum menjalankan ulang.');
	}
	return executeProposal(db, context, proposalId);
}

export async function cancelProposal(
	db: Database,
	context: GatewayContext,
	proposalId: string,
	reason?: string
): Promise<GatewayOutcome> {
	if (context.actor.type !== 'user')
		return reject('forbidden', 'Hanya pengguna yang bisa membatalkan usulan.');
	await lockWorkspace(db, context.workspaceId, 'share');
	const loaded = await loadProposal(db, proposalId);
	if (!loaded) return reject('not_found', 'Usulan tidak ditemukan.');
	if (loaded.row.status !== 'menunggu') return reject('bad_state', 'Usulan ini sudah diputuskan.');
	const updated = await transition(db, loaded.row, {
		status: 'dibatalkan',
		decisionReason: reason?.slice(0, 300) ?? null
	});
	await appendAudit(db, {
		actor: context.actor,
		eventType: 'dibatalkan',
		entityType: 'proposal',
		entityId: proposalId,
		proposalId
	});
	return { kind: 'declined', proposal: toView(updated) };
}

export async function setAgentPaused(db: Database, context: GatewayContext, paused: boolean) {
	if (context.actor.type !== 'user') throw new ActionError('Hanya pengguna yang bisa menjeda agen');
	const workspace = await lockWorkspace(db, context.workspaceId, 'update');
	if (workspace.agentPaused === paused) return { changed: false, cancelled: 0 };

	await db
		.update(workspaces)
		.set({ agentPaused: paused, agentPausedAt: paused ? sql`now()` : null })
		.where(eq(workspaces.id, context.workspaceId));

	let cancelled = 0;
	if (paused) {
		await cancelWorkspaceRuns(db);
		const waiting = await db
			.select()
			.from(proposals)
			.where(
				and(
					eq(proposals.workspaceId, context.workspaceId),
					eq(proposals.status, 'menunggu'),
					eq(proposals.proposerType, 'agent')
				)
			)
			.for('update');
		for (const row of waiting) {
			await transition(db, row, { status: 'dibatalkan', decisionReason: 'Agen dijeda' });
			await appendAudit(db, {
				actor: context.actor,
				eventType: 'dibatalkan',
				entityType: 'proposal',
				entityId: row.id,
				proposalId: row.id,
				after: { alasan: 'jeda_agen' }
			});
			cancelled += 1;
		}
	}
	await appendAudit(db, {
		actor: context.actor,
		eventType: paused ? 'jeda_agen' : 'lanjut_agen',
		after: { usulanDibatalkan: cancelled }
	});
	return { changed: true, cancelled };
}

export async function decideAndExecute(
	withWorkspace: WithWorkspace,
	context: GatewayContext,
	input: DecisionInput
): Promise<GatewayOutcome> {
	const decided = await withWorkspace((db) => decideProposal(db, context, input));
	if (decided.kind !== 'approved') return decided;
	return withWorkspace((db) => executeProposal(db, context, decided.proposal.id));
}
