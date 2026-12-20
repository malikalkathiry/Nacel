import { createHash } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { classifyCashImportRows } from '../../../cash/import.js';
import {
	cashAccountTypeLabels,
	cashAccountTypes,
	cashCategoryKindLabels,
	cashCategoryKinds,
	cashInKinds,
	cashOutKinds,
	cashTransactionKindLabels
} from '../../../cash/ledger.js';
import { MAX_IMPORT_ROWS } from '../../../sales/import.js';
import type { Database } from '../../db/context.js';
import {
	cashAccounts,
	cashCategories,
	cashImportBatches,
	cashImportRows,
	cashReconciliationItems,
	cashReconciliations,
	cashTransactions,
	purchaseOrders,
	salesOrders
} from '../../db/schema.js';
import { ActionError, type ActionContext, type ActionDefinition } from '../types.js';
import { define, optionalText, priceIdr, provenance, rupiah, text } from './shared.js';

const cashAmountIdr = z.number().int().min(1).max(1_000_000_000_000);

async function bumpCashAccountVersion(db: Database, workspaceId: string, accountId: string) {
	await db
		.update(cashAccounts)
		.set({ version: sql`${cashAccounts.version} + 1`, updatedAt: sql`now()` })
		.where(and(eq(cashAccounts.workspaceId, workspaceId), eq(cashAccounts.id, accountId)));
}

async function nextCashSequence(db: Database, workspaceId: string) {
	await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`kas:${workspaceId}`}))`);
	const next = await db.execute<{ seq: number }>(sql`
		SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM cash_transactions WHERE workspace_id = ${workspaceId}
	`);
	const seq = Number(next.rows[0].seq);
	return { seq, number: `KAS-${String(seq).padStart(4, '0')}` };
}

async function insertCashEntry(
	db: Database,
	context: ActionContext,
	params: {
		accountId: string;
		direction: 'masuk' | 'keluar';
		trxKind: string;
		categoryId?: string;
		amountIdr: number;
		trxDate?: string;
		externalRef?: string;
		description: string;
		status: 'draf' | 'terbit';
		salesOrderId?: string;
		purchaseOrderId?: string;
	}
) {
	const [account] = await db
		.select({ id: cashAccounts.id, archivedAt: cashAccounts.archivedAt })
		.from(cashAccounts)
		.where(
			and(eq(cashAccounts.workspaceId, context.workspaceId), eq(cashAccounts.id, params.accountId))
		)
		.for('update');
	if (!account || account.archivedAt)
		throw new ActionError('Rekening kas tidak ditemukan atau sudah diarsipkan');

	if (params.categoryId) {
		const [cat] = await db
			.select({
				id: cashCategories.id,
				kind: cashCategories.kind,
				archivedAt: cashCategories.archivedAt
			})
			.from(cashCategories)
			.where(
				and(
					eq(cashCategories.workspaceId, context.workspaceId),
					eq(cashCategories.id, params.categoryId)
				)
			)
			.for('update');
		if (!cat || cat.archivedAt)
			throw new ActionError('Kategori tidak ditemukan atau sudah diarsipkan');
		if (cat.kind !== params.direction)
			throw new ActionError('Jenis kategori tidak sesuai dengan arah transaksi');
	}

	if (params.salesOrderId) {
		if (params.direction !== 'masuk')
			throw new ActionError('Pesanan penjualan hanya dapat ditautkan ke uang masuk');
		const [order] = await db
			.select({ id: salesOrders.id })
			.from(salesOrders)
			.where(
				and(
					eq(salesOrders.workspaceId, context.workspaceId),
					eq(salesOrders.id, params.salesOrderId)
				)
			);
		if (!order) throw new ActionError('Pesanan penjualan tidak ditemukan');
	}

	if (params.purchaseOrderId) {
		if (params.direction !== 'keluar')
			throw new ActionError('Pesanan pembelian hanya dapat ditautkan ke uang keluar');
		const [po] = await db
			.select({ id: purchaseOrders.id })
			.from(purchaseOrders)
			.where(
				and(
					eq(purchaseOrders.workspaceId, context.workspaceId),
					eq(purchaseOrders.id, params.purchaseOrderId)
				)
			);
		if (!po) throw new ActionError('Pesanan pembelian tidak ditemukan');
	}

	const { seq, number } = await nextCashSequence(db, context.workspaceId);
	const prov = provenance(context);
	const inserted = await db.execute<{ id: string; number: string }>(sql`
		INSERT INTO cash_transactions (
			workspace_id, seq, number, account_id, category_id, direction, trx_kind,
			amount_idr, trx_date, external_ref, description, status,
			sales_order_id, purchase_order_id,
			created_by_type, created_by_id, created_by_proposal_id
		) VALUES (
			${context.workspaceId},
			${seq},
			${number},
			${params.accountId},
			${params.categoryId ?? null},
			${params.direction},
			${params.trxKind},
			${params.amountIdr},
			COALESCE(${params.trxDate ?? null}::date, workspace_today()),
			${params.externalRef ?? null},
			${params.description},
			${params.status},
			${params.salesOrderId ?? null},
			${params.purchaseOrderId ?? null},
			${prov.createdByType},
			${prov.createdById},
			${prov.createdByProposalId}
		)
		RETURNING id, number
	`);
	await bumpCashAccountVersion(db, context.workspaceId, params.accountId);
	const row = inserted.rows[0];
	return {
		entityType: 'cash_transaction',
		entityId: row.id,
		before: null,
		after: {
			number: row.number,
			accountId: params.accountId,
			direction: params.direction,
			trxKind: params.trxKind,
			amountIdr: params.amountIdr,
			status: params.status
		}
	};
}

const cashAccountCreate = define({
	type: 'cash_account.create',
	risk: 'R1',
	schema: z
		.object({
			name: text(80),
			accountType: z.enum(cashAccountTypes),
			accountNumberLast4: z
				.string()
				.trim()
				.regex(/^[0-9A-Za-z]{2,8}$/)
				.optional(),
			openingBalanceIdr: priceIdr.default(0)
		})
		.strict(),
	describe: (params) => ({
		summary: `Buat rekening ${cashAccountTypeLabels[params.accountType]} "${params.name}"`,
		impacts: [
			`Menambahkan rekening dengan saldo awal ${rupiah(params.openingBalanceIdr)}.`,
			'Dapat diarsipkan bila belum dipakai rekonsiliasi aktif.'
		]
	}),
	execute: async (db, params, context) => {
		const prov = provenance(context);
		const inserted = await db.execute<{ id: string }>(sql`
			INSERT INTO cash_accounts (
				workspace_id, name, account_type, account_number_last4, opening_balance_idr,
				created_by_type, created_by_id, created_by_proposal_id
			) VALUES (
				${context.workspaceId},
				${params.name},
				${params.accountType},
				${params.accountNumberLast4 ?? null},
				${params.openingBalanceIdr},
				${prov.createdByType},
				${prov.createdById},
				${prov.createdByProposalId}
			)
			ON CONFLICT (workspace_id, lower(btrim(name)))
			WHERE archived_at IS NULL
			DO NOTHING
			RETURNING id
		`);
		const row = inserted.rows[0];
		if (!row) throw new ActionError('Nama rekening aktif sudah digunakan');
		return {
			entityType: 'cash_account',
			entityId: row.id,
			before: null,
			after: {
				name: params.name,
				accountType: params.accountType,
				openingBalanceIdr: params.openingBalanceIdr
			}
		};
	}
});

const cashAccountArchive = define({
	type: 'cash_account.archive',
	risk: 'R1',
	schema: z.object({ accountId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [acc] = await db
			.select({ name: cashAccounts.name })
			.from(cashAccounts)
			.where(eq(cashAccounts.id, params.accountId));
		return {
			summary: `Arsipkan rekening "${acc?.name ?? 'rekening'}"`,
			impacts: ['Rekening tidak menerima transaksi baru, histori lama tetap tersimpan.']
		};
	},
	baseTargets: (params) => [{ table: 'cash_accounts', id: params.accountId }],
	execute: async (db, params, context) => {
		const [existing] = await db
			.select({ id: cashAccounts.id, name: cashAccounts.name, archivedAt: cashAccounts.archivedAt })
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, params.accountId)
				)
			)
			.for('update');
		if (!existing || existing.archivedAt)
			throw new ActionError('Rekening kas tidak ditemukan atau sudah diarsipkan');
		const [openRec] = await db
			.select({ id: cashReconciliations.id })
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.accountId, params.accountId),
					eq(cashReconciliations.status, 'draf')
				)
			);
		if (openRec) throw new ActionError('Rekening memiliki draf rekonsiliasi aktif');
		await db
			.update(cashAccounts)
			.set({
				archivedAt: sql`now()`,
				version: sql`${cashAccounts.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, params.accountId)
				)
			);
		return {
			entityType: 'cash_account',
			entityId: params.accountId,
			before: { name: existing.name, archivedAt: null },
			after: { name: existing.name, archivedAt: true }
		};
	}
});

const cashCategoryCreate = define({
	type: 'cash_category.create',
	risk: 'R1',
	schema: z
		.object({
			name: text(60),
			kind: z.enum(cashCategoryKinds)
		})
		.strict(),
	describe: (params) => ({
		summary: `Tambah kategori ${cashCategoryKindLabels[params.kind]} "${params.name}"`,
		impacts: ['Menambah pilihan kategori pengelompokan kas.']
	}),
	execute: async (db, params, context) => {
		const prov = provenance(context);
		const inserted = await db.execute<{ id: string }>(sql`
			INSERT INTO cash_categories (
				workspace_id, name, kind,
				created_by_type, created_by_id, created_by_proposal_id
			) VALUES (
				${context.workspaceId},
				${params.name},
				${params.kind},
				${prov.createdByType},
				${prov.createdById},
				${prov.createdByProposalId}
			)
			ON CONFLICT (workspace_id, kind, lower(btrim(name)))
			WHERE archived_at IS NULL
			DO NOTHING
			RETURNING id
		`);
		const row = inserted.rows[0];
		if (!row) throw new ActionError('Kategori dengan nama tersebut sudah ada');
		return {
			entityType: 'cash_category',
			entityId: row.id,
			before: null,
			after: { name: params.name, kind: params.kind }
		};
	}
});

const cashCategoryArchive = define({
	type: 'cash_category.archive',
	risk: 'R1',
	schema: z.object({ categoryId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [cat] = await db
			.select({ name: cashCategories.name })
			.from(cashCategories)
			.where(eq(cashCategories.id, params.categoryId));
		return {
			summary: `Arsipkan kategori "${cat?.name ?? 'kategori'}"`,
			impacts: ['Kategori disembunyikan dari pilihan baru, histori transaksi tetap utuh.']
		};
	},
	baseTargets: (params) => [{ table: 'cash_categories', id: params.categoryId }],
	execute: async (db, params, context) => {
		const [existing] = await db
			.select({
				id: cashCategories.id,
				name: cashCategories.name,
				archivedAt: cashCategories.archivedAt
			})
			.from(cashCategories)
			.where(
				and(
					eq(cashCategories.workspaceId, context.workspaceId),
					eq(cashCategories.id, params.categoryId)
				)
			)
			.for('update');
		if (!existing || existing.archivedAt)
			throw new ActionError('Kategori tidak ditemukan atau sudah diarsipkan');
		await db
			.update(cashCategories)
			.set({
				archivedAt: sql`now()`,
				version: sql`${cashCategories.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashCategories.workspaceId, context.workspaceId),
					eq(cashCategories.id, params.categoryId)
				)
			);
		return {
			entityType: 'cash_category',
			entityId: params.categoryId,
			before: { name: existing.name, archivedAt: null },
			after: { name: existing.name, archivedAt: true }
		};
	}
});

const cashTransactionCreateDraft = define({
	type: 'cash_transaction.create_draft',
	risk: 'R1',
	schema: z
		.object({
			accountId: z.uuid(),
			direction: z.enum(['masuk', 'keluar']),
			amountIdr: cashAmountIdr,
			trxDate: z.iso.date().optional(),
			externalRef: optionalText(120),
			description: text(300)
		})
		.strict(),
	describe: async (params, db) => {
		const [acc] = await db
			.select({ name: cashAccounts.name })
			.from(cashAccounts)
			.where(eq(cashAccounts.id, params.accountId));
		return {
			summary: `Siapkan draf ${params.direction === 'masuk' ? 'uang masuk' : 'uang keluar'} ${rupiah(params.amountIdr)} (${acc?.name ?? 'rekening'})`,
			impacts: [
				'Masuk ke tab Belum dikategorikan. Saldo belum berubah sampai dikategorikan atau dicocokkan.'
			]
		};
	},
	baseTargets: (params) => [{ table: 'cash_accounts', id: params.accountId }],
	execute: async (db, params, context) =>
		insertCashEntry(db, context, {
			accountId: params.accountId,
			direction: params.direction,
			trxKind: params.direction === 'masuk' ? 'pendapatan_lain' : 'beban_lain',
			amountIdr: params.amountIdr,
			trxDate: params.trxDate,
			externalRef: params.externalRef,
			description: params.description,
			status: 'draf'
		})
});

const cashTransactionRecordIn = define({
	type: 'cash_transaction.record_in',
	risk: 'R2',
	schema: z
		.object({
			accountId: z.uuid(),
			trxKind: z.enum(cashInKinds).default('pendapatan_lain'),
			categoryId: z.uuid().optional(),
			amountIdr: cashAmountIdr,
			trxDate: z.iso.date().optional(),
			externalRef: optionalText(120),
			description: text(300),
			salesOrderId: z.uuid().optional()
		})
		.strict(),
	describe: async (params, db) => {
		const [acc] = await db
			.select({ name: cashAccounts.name })
			.from(cashAccounts)
			.where(eq(cashAccounts.id, params.accountId));
		return {
			summary: `Catat uang masuk ${rupiah(params.amountIdr)} ke ${acc?.name ?? 'rekening'} (${cashTransactionKindLabels[params.trxKind]})`,
			impacts: ['Menerbitkan transaksi dan menambah saldo rekening di buku kas.']
		};
	},
	baseTargets: (params) => [
		{ table: 'cash_accounts', id: params.accountId },
		...(params.categoryId ? [{ table: 'cash_categories' as const, id: params.categoryId }] : [])
	],
	execute: async (db, params, context) =>
		insertCashEntry(db, context, {
			accountId: params.accountId,
			direction: 'masuk',
			trxKind: params.trxKind,
			categoryId: params.categoryId,
			amountIdr: params.amountIdr,
			trxDate: params.trxDate,
			externalRef: params.externalRef,
			description: params.description,
			status: 'terbit',
			salesOrderId: params.salesOrderId
		})
});

const cashTransactionRecordOut = define({
	type: 'cash_transaction.record_out',
	risk: 'R2',
	schema: z
		.object({
			accountId: z.uuid(),
			trxKind: z.enum(cashOutKinds).default('beban_lain'),
			categoryId: z.uuid().optional(),
			amountIdr: cashAmountIdr,
			trxDate: z.iso.date().optional(),
			externalRef: optionalText(120),
			description: text(300),
			purchaseOrderId: z.uuid().optional()
		})
		.strict(),
	describe: async (params, db) => {
		const [acc] = await db
			.select({ name: cashAccounts.name })
			.from(cashAccounts)
			.where(eq(cashAccounts.id, params.accountId));
		return {
			summary: `Catat uang keluar ${rupiah(params.amountIdr)} dari ${acc?.name ?? 'rekening'} (${cashTransactionKindLabels[params.trxKind]})`,
			impacts: ['Menerbitkan transaksi dan mengurangi saldo rekening di buku kas.']
		};
	},
	baseTargets: (params) => [
		{ table: 'cash_accounts', id: params.accountId },
		...(params.categoryId ? [{ table: 'cash_categories' as const, id: params.categoryId }] : [])
	],
	execute: async (db, params, context) =>
		insertCashEntry(db, context, {
			accountId: params.accountId,
			direction: 'keluar',
			trxKind: params.trxKind,
			categoryId: params.categoryId,
			amountIdr: params.amountIdr,
			trxDate: params.trxDate,
			externalRef: params.externalRef,
			description: params.description,
			status: 'terbit',
			purchaseOrderId: params.purchaseOrderId
		})
});

const cashTransactionCategorize = define({
	type: 'cash_transaction.categorize',
	risk: 'R2',
	schema: z
		.object({
			transactionId: z.uuid(),
			categoryId: z.uuid(),
			trxKind: z.enum([...cashInKinds, ...cashOutKinds]).optional(),
			salesOrderId: z.uuid().optional(),
			purchaseOrderId: z.uuid().optional()
		})
		.strict(),
	describe: async (params, db) => {
		const [trx] = await db
			.select({ number: cashTransactions.number, amountIdr: cashTransactions.amountIdr })
			.from(cashTransactions)
			.where(eq(cashTransactions.id, params.transactionId));
		const [cat] = await db
			.select({ name: cashCategories.name })
			.from(cashCategories)
			.where(eq(cashCategories.id, params.categoryId));
		return {
			summary: `Kategorikan ${trx?.number ?? 'transaksi'} (${trx ? rupiah(trx.amountIdr) : ''}) ke "${cat?.name ?? 'kategori'}"`,
			impacts: ['Mengubah status Draf menjadi Terbit dan memperbarui saldo rekening.']
		};
	},
	resolveBaseTargets: async (params, db) => {
		const [trx] = await db
			.select({ accountId: cashTransactions.accountId })
			.from(cashTransactions)
			.where(eq(cashTransactions.id, params.transactionId));
		return [
			...(trx ? [{ table: 'cash_accounts' as const, id: trx.accountId }] : []),
			{ table: 'cash_transactions' as const, id: params.transactionId },
			{ table: 'cash_categories' as const, id: params.categoryId }
		];
	},
	execute: async (db, params, context) => {
		const [meta] = await db
			.select({ accountId: cashTransactions.accountId })
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.id, params.transactionId)
				)
			);
		if (!meta) throw new ActionError('Transaksi kas tidak ditemukan');

		await db
			.select({ id: cashAccounts.id })
			.from(cashAccounts)
			.where(
				and(eq(cashAccounts.workspaceId, context.workspaceId), eq(cashAccounts.id, meta.accountId))
			)
			.for('update');

		const [trx] = await db
			.select()
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.id, params.transactionId)
				)
			)
			.for('update');
		if (!trx) throw new ActionError('Transaksi kas tidak ditemukan');
		if (trx.status !== 'draf')
			throw new ActionError('Hanya transaksi Belum dikategorikan yang bisa diterbitkan');

		const [cat] = await db
			.select()
			.from(cashCategories)
			.where(
				and(
					eq(cashCategories.workspaceId, context.workspaceId),
					eq(cashCategories.id, params.categoryId)
				)
			)
			.for('update');
		if (!cat || cat.archivedAt)
			throw new ActionError('Kategori tidak ditemukan atau sudah diarsipkan');
		if (cat.kind !== trx.direction)
			throw new ActionError('Jenis kategori tidak sesuai dengan arah transaksi');

		if (params.trxKind) {
			const validKinds =
				trx.direction === 'masuk'
					? (cashInKinds as readonly string[])
					: (cashOutKinds as readonly string[]);
			if (!validKinds.includes(params.trxKind))
				throw new ActionError('Jenis transaksi tidak sesuai dengan arah masuk/keluar');
		}

		if (params.salesOrderId) {
			if (trx.direction !== 'masuk')
				throw new ActionError('Pesanan penjualan hanya untuk uang masuk');
			const [so] = await db
				.select({ id: salesOrders.id })
				.from(salesOrders)
				.where(
					and(
						eq(salesOrders.workspaceId, context.workspaceId),
						eq(salesOrders.id, params.salesOrderId)
					)
				);
			if (!so) throw new ActionError('Pesanan penjualan tidak ditemukan');
		}
		if (params.purchaseOrderId) {
			if (trx.direction !== 'keluar')
				throw new ActionError('Pesanan pembelian hanya untuk uang keluar');
			const [po] = await db
				.select({ id: purchaseOrders.id })
				.from(purchaseOrders)
				.where(
					and(
						eq(purchaseOrders.workspaceId, context.workspaceId),
						eq(purchaseOrders.id, params.purchaseOrderId)
					)
				);
			if (!po) throw new ActionError('Pesanan pembelian tidak ditemukan');
		}

		await db
			.update(cashTransactions)
			.set({
				categoryId: params.categoryId,
				trxKind: params.trxKind ?? trx.trxKind,
				salesOrderId: params.salesOrderId ?? trx.salesOrderId,
				purchaseOrderId: params.purchaseOrderId ?? trx.purchaseOrderId,
				status: 'terbit',
				version: sql`${cashTransactions.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.id, params.transactionId)
				)
			);
		await bumpCashAccountVersion(db, context.workspaceId, trx.accountId);

		return {
			entityType: 'cash_transaction',
			entityId: trx.id,
			before: { status: trx.status, categoryId: trx.categoryId },
			after: { status: 'terbit', categoryId: params.categoryId, number: trx.number }
		};
	}
});

const cashTransactionMatch = define({
	type: 'cash_transaction.match',
	risk: 'R2',
	schema: z
		.object({
			draftTransactionId: z.uuid(),
			targetTransactionId: z.uuid()
		})
		.strict()
		.refine((value) => value.draftTransactionId !== value.targetTransactionId, {
			path: ['targetTransactionId']
		}),
	describe: async (params, db) => {
		const [draft] = await db
			.select({ number: cashTransactions.number, amountIdr: cashTransactions.amountIdr })
			.from(cashTransactions)
			.where(eq(cashTransactions.id, params.draftTransactionId));
		const [target] = await db
			.select({ number: cashTransactions.number })
			.from(cashTransactions)
			.where(eq(cashTransactions.id, params.targetTransactionId));
		return {
			summary: `Cocokkan draf ${draft?.number ?? ''} dengan ${target?.number ?? ''} (${draft ? rupiah(draft.amountIdr) : ''})`,
			impacts: ['Menandai draf sebagai Dicocokkan agar nominal tidak terhitung ganda pada saldo.']
		};
	},
	resolveBaseTargets: async (params, db) => {
		const rows = await db
			.select({ id: cashTransactions.id, accountId: cashTransactions.accountId })
			.from(cashTransactions)
			.where(inArray(cashTransactions.id, [params.draftTransactionId, params.targetTransactionId]));
		const accountTargets = [...new Set(rows.map((r) => r.accountId))]
			.sort()
			.map((id) => ({ table: 'cash_accounts' as const, id }));
		const trxTargets = [params.draftTransactionId, params.targetTransactionId]
			.sort()
			.map((id) => ({ table: 'cash_transactions' as const, id }));
		return [...accountTargets, ...trxTargets];
	},
	execute: async (db, params, context) => {
		const preview = await db
			.select({ id: cashTransactions.id, accountId: cashTransactions.accountId })
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					inArray(cashTransactions.id, [params.draftTransactionId, params.targetTransactionId])
				)
			);
		for (const accountId of [...new Set(preview.map((r) => r.accountId))].sort()) {
			await db
				.select({ id: cashAccounts.id })
				.from(cashAccounts)
				.where(
					and(eq(cashAccounts.workspaceId, context.workspaceId), eq(cashAccounts.id, accountId))
				)
				.for('update');
		}

		const sortedIds = [params.draftTransactionId, params.targetTransactionId].sort();
		const locked = await db
			.select()
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					inArray(cashTransactions.id, sortedIds)
				)
			)
			.orderBy(cashTransactions.id)
			.for('update');
		const draft = locked.find((r) => r.id === params.draftTransactionId);
		const target = locked.find((r) => r.id === params.targetTransactionId);
		if (!draft || !target) throw new ActionError('Transaksi kas tidak ditemukan');
		if (draft.status !== 'draf')
			throw new ActionError('Hanya transaksi berstatus Draf yang bisa dicocokkan');
		if (target.status !== 'terbit')
			throw new ActionError('Transaksi tujuan pencocokan harus berstatus Terbit');
		if (draft.accountId !== target.accountId)
			throw new ActionError('Pencocokan harus berada pada rekening yang sama');
		if (draft.direction !== target.direction)
			throw new ActionError('Arah masuk/keluar transaksi tidak sama');
		if (draft.amountIdr !== target.amountIdr)
			throw new ActionError('Nominal transaksi tidak sama dengan transaksi tujuan');

		await db
			.update(cashTransactions)
			.set({
				status: 'dicocokkan',
				matchedTransactionId: target.id,
				version: sql`${cashTransactions.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.id, draft.id)
				)
			);
		await bumpCashAccountVersion(db, context.workspaceId, draft.accountId);

		return {
			entityType: 'cash_transaction',
			entityId: draft.id,
			before: { status: draft.status, matchedTransactionId: null },
			after: { status: 'dicocokkan', matchedTransactionId: target.id, number: draft.number }
		};
	}
});

const cashTransactionVoid = define({
	type: 'cash_transaction.void',
	risk: 'R2',
	schema: z.object({ transactionId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [trx] = await db
			.select({ number: cashTransactions.number, amountIdr: cashTransactions.amountIdr })
			.from(cashTransactions)
			.where(eq(cashTransactions.id, params.transactionId));
		return {
			summary: `Batalkan transaksi ${trx?.number ?? 'kas'} (${trx ? rupiah(trx.amountIdr) : ''})`,
			impacts: ['Mengubah status menjadi Dibatalkan dan mengeluarkannya dari saldo rekening.']
		};
	},
	resolveBaseTargets: async (params, db) => {
		const [trx] = await db
			.select({ accountId: cashTransactions.accountId })
			.from(cashTransactions)
			.where(eq(cashTransactions.id, params.transactionId));
		return [
			...(trx ? [{ table: 'cash_accounts' as const, id: trx.accountId }] : []),
			{ table: 'cash_transactions' as const, id: params.transactionId }
		];
	},
	execute: async (db, params, context) => {
		const [meta] = await db
			.select({ accountId: cashTransactions.accountId })
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.id, params.transactionId)
				)
			);
		if (!meta) throw new ActionError('Transaksi kas tidak ditemukan');

		await db
			.select({ id: cashAccounts.id })
			.from(cashAccounts)
			.where(
				and(eq(cashAccounts.workspaceId, context.workspaceId), eq(cashAccounts.id, meta.accountId))
			)
			.for('update');

		const openDrafts = await db
			.select({ id: cashReconciliations.id })
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.accountId, meta.accountId),
					eq(cashReconciliations.status, 'draf')
				)
			)
			.orderBy(cashReconciliations.id)
			.for('update');

		const [trx] = await db
			.select()
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.id, params.transactionId)
				)
			)
			.for('update');
		if (!trx) throw new ActionError('Transaksi kas tidak ditemukan');
		if (trx.status === 'dibatalkan') throw new ActionError('Transaksi sudah dibatalkan');
		if (trx.status === 'dicocokkan')
			throw new ActionError('Transaksi hasil pencocokan tidak dapat dibatalkan langsung');
		if (trx.reconciliationId)
			throw new ActionError('Transaksi yang sudah direkonsiliasi tidak dapat dibatalkan');

		const [matchedChild] = await db
			.select({ id: cashTransactions.id })
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.matchedTransactionId, trx.id)
				)
			);
		if (matchedChild) throw new ActionError('Transaksi sudah dirujuk oleh baris pencocokan lain');

		if (openDrafts.length > 0) {
			const removed = await db
				.delete(cashReconciliationItems)
				.where(
					and(
						eq(cashReconciliationItems.workspaceId, context.workspaceId),
						eq(cashReconciliationItems.transactionId, trx.id)
					)
				)
				.returning({ reconciliationId: cashReconciliationItems.reconciliationId });
			const affectedRecIds = [...new Set(removed.map((r) => r.reconciliationId))];
			if (affectedRecIds.length > 0) {
				await db
					.update(cashReconciliations)
					.set({
						version: sql`${cashReconciliations.version} + 1`,
						updatedAt: sql`now()`
					})
					.where(
						and(
							eq(cashReconciliations.workspaceId, context.workspaceId),
							inArray(cashReconciliations.id, affectedRecIds)
						)
					);
			}
		}

		await db
			.update(cashTransactions)
			.set({
				status: 'dibatalkan',
				version: sql`${cashTransactions.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(cashTransactions.workspaceId, context.workspaceId), eq(cashTransactions.id, trx.id))
			);
		await bumpCashAccountVersion(db, context.workspaceId, trx.accountId);

		return {
			entityType: 'cash_transaction',
			entityId: trx.id,
			before: { status: trx.status },
			after: { status: 'dibatalkan', number: trx.number }
		};
	}
});

const cashImportRowInputSchema = z
	.object({
		rowNo: z.number().int().min(1),
		trxDateRaw: z.string().max(40).nullable().optional(),
		description: z.string().max(400).nullable().optional(),
		externalRef: z.string().max(150).nullable().optional(),
		amountRaw: z.string().max(60).nullable().optional(),
		creditInRaw: z.string().max(60).nullable().optional(),
		debitOutRaw: z.string().max(60).nullable().optional()
	})
	.strict();

const cashImportCreate = define({
	type: 'cash_import.create',
	risk: 'R1',
	userOnly: true,
	allowSystem: true,
	schema: z
		.object({
			accountId: z.uuid(),
			fileName: text(200),
			fileSha256: z.string().regex(/^[0-9a-f]{64}$/),
			rows: z.array(cashImportRowInputSchema).min(1).max(MAX_IMPORT_ROWS)
		})
		.strict(),
	describe: async (params, db) => {
		const [acc] = await db
			.select({ name: cashAccounts.name })
			.from(cashAccounts)
			.where(eq(cashAccounts.id, params.accountId));
		return {
			summary: `Unggah mutasi ${acc?.name ?? 'rekening'}: ${params.fileName} (${params.rows.length} baris)`,
			impacts: [
				'Menyimpan draf pratinjau impor dan memeriksa duplikasi terhadap mutasi yang sudah tercatat.',
				'Saldo rekening belum berubah.'
			]
		};
	},
	baseTargets: (params) => [{ table: 'cash_accounts', id: params.accountId }],
	execute: async (db, params, context) => {
		const [account] = await db
			.select({ id: cashAccounts.id, archivedAt: cashAccounts.archivedAt })
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, params.accountId)
				)
			)
			.for('update');
		if (!account || account.archivedAt)
			throw new ActionError('Rekening kas tidak ditemukan atau sudah diarsipkan');

		const classified = classifyCashImportRows(params.rows, { accountId: params.accountId });
		const withHash = classified.map((row) => ({
			...row,
			dedupKey: row.dedupBase
				? createHash('sha256').update(row.dedupBase, 'utf8').digest('hex')
				: null
		}));

		const keys = [
			...new Set(withHash.map((r) => r.dedupKey).filter((k): k is string => Boolean(k)))
		];
		const existingSet = new Set<string>();
		if (keys.length > 0) {
			const existingRows = await db
				.select({ dedupKey: cashTransactions.dedupKey })
				.from(cashTransactions)
				.where(
					and(
						eq(cashTransactions.workspaceId, context.workspaceId),
						eq(cashTransactions.accountId, params.accountId),
						sql`${cashTransactions.status} <> 'dibatalkan'`,
						inArray(cashTransactions.dedupKey, keys)
					)
				);
			for (const r of existingRows) {
				if (r.dedupKey) existingSet.add(r.dedupKey);
			}
		}

		const finalRows = withHash.map((row) => {
			if (row.rowStatus === 'siap' && row.dedupKey && existingSet.has(row.dedupKey)) {
				return {
					...row,
					rowStatus: 'duplikat' as const,
					errorReason: 'Transaksi sudah pernah diimpor'
				};
			}
			return row;
		});

		const validRows = finalRows.filter((r) => r.rowStatus === 'siap').length;
		const skippedRows = finalRows.filter((r) => r.rowStatus === 'duplikat').length;
		const errorRows = finalRows.filter((r) => r.rowStatus === 'galat').length;
		const prov = provenance(context);

		const insertedBatch = await db.execute<{ id: string }>(sql`
			INSERT INTO cash_import_batches (
				workspace_id, account_id, file_name, file_sha256,
				total_rows, valid_rows, skipped_rows, error_rows,
				created_by_type, created_by_id, created_by_proposal_id
			) VALUES (
				${context.workspaceId},
				${params.accountId},
				${params.fileName},
				${params.fileSha256},
				${finalRows.length},
				${validRows},
				${skippedRows},
				${errorRows},
				${prov.createdByType},
				${prov.createdById},
				${prov.createdByProposalId}
			)
			ON CONFLICT (workspace_id, account_id, file_sha256)
			WHERE status <> 'dibatalkan'
			DO NOTHING
			RETURNING id
		`);
		const batch = insertedBatch.rows[0];
		if (!batch) throw new ActionError('Berkas mutasi ini sudah pernah diunggah untuk rekening ini');

		await db.insert(cashImportRows).values(
			finalRows.map((row) => ({
				workspaceId: context.workspaceId,
				batchId: batch.id,
				rowNo: row.rowNo,
				trxDate: row.trxDate,
				direction: row.direction,
				amountIdr: row.amountIdr,
				externalRef: row.externalRef,
				description: row.description,
				dedupKey: row.dedupKey,
				rowStatus: row.rowStatus,
				errorReason: row.errorReason
			}))
		);

		return {
			entityType: 'cash_import_batch',
			entityId: batch.id,
			before: null,
			after: {
				accountId: params.accountId,
				fileName: params.fileName,
				totalRows: finalRows.length,
				validRows,
				skippedRows,
				errorRows
			}
		};
	}
});

const cashImportCancel = define({
	type: 'cash_import.cancel',
	risk: 'R1',
	schema: z.object({ batchId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [batch] = await db
			.select({ fileName: cashImportBatches.fileName })
			.from(cashImportBatches)
			.where(eq(cashImportBatches.id, params.batchId));
		return {
			summary: `Batalkan draf impor mutasi ${batch?.fileName ?? ''}`.trim(),
			impacts: ['Menandai draf impor dibatalkan agar berkas bisa diunggah ulang bila perlu.']
		};
	},
	baseTargets: (params) => [{ table: 'cash_import_batches', id: params.batchId }],
	execute: async (db, params, context) => {
		const [batch] = await db
			.select({ id: cashImportBatches.id, status: cashImportBatches.status })
			.from(cashImportBatches)
			.where(
				and(
					eq(cashImportBatches.workspaceId, context.workspaceId),
					eq(cashImportBatches.id, params.batchId)
				)
			)
			.for('update');
		if (!batch) throw new ActionError('Batch impor mutasi tidak ditemukan');
		if (batch.status !== 'draf') throw new ActionError('Hanya draf impor yang dapat dibatalkan');

		await db
			.update(cashImportBatches)
			.set({
				status: 'dibatalkan',
				version: sql`${cashImportBatches.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashImportBatches.workspaceId, context.workspaceId),
					eq(cashImportBatches.id, params.batchId)
				)
			);

		return {
			entityType: 'cash_import_batch',
			entityId: params.batchId,
			before: { status: 'draf' },
			after: { status: 'dibatalkan' }
		};
	}
});

const cashImportCommit = define({
	type: 'cash_import.commit',
	risk: 'R2',
	schema: z.object({ batchId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [batch] = await db
			.select({ fileName: cashImportBatches.fileName, validRows: cashImportBatches.validRows })
			.from(cashImportBatches)
			.where(eq(cashImportBatches.id, params.batchId));
		return {
			summary: `Impor mutasi ${batch?.fileName ?? 'CSV'} (${batch?.validRows ?? 0} baris siap) ke Belum dikategorikan`,
			impacts: [
				'Menyimpan baris siap ke tab Belum dikategorikan sebagai draf.',
				'Saldo rekening belum berubah sampai transaksi dikategorikan atau dicocokkan.'
			]
		};
	},
	resolveBaseTargets: async (params, db) => {
		const [batch] = await db
			.select({ accountId: cashImportBatches.accountId })
			.from(cashImportBatches)
			.where(eq(cashImportBatches.id, params.batchId));
		return [
			...(batch ? [{ table: 'cash_accounts' as const, id: batch.accountId }] : []),
			{ table: 'cash_import_batches' as const, id: params.batchId }
		];
	},
	execute: async (db, params, context) => {
		const [batchMeta] = await db
			.select({ accountId: cashImportBatches.accountId })
			.from(cashImportBatches)
			.where(
				and(
					eq(cashImportBatches.workspaceId, context.workspaceId),
					eq(cashImportBatches.id, params.batchId)
				)
			);
		if (!batchMeta) throw new ActionError('Batch impor mutasi tidak ditemukan');

		const [account] = await db
			.select({ id: cashAccounts.id, archivedAt: cashAccounts.archivedAt })
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, batchMeta.accountId)
				)
			)
			.for('update');
		if (!account || account.archivedAt)
			throw new ActionError('Rekening kas tidak ditemukan atau sudah diarsipkan');

		const [batch] = await db
			.select()
			.from(cashImportBatches)
			.where(
				and(
					eq(cashImportBatches.workspaceId, context.workspaceId),
					eq(cashImportBatches.id, params.batchId)
				)
			)
			.for('update');
		if (!batch) throw new ActionError('Batch impor mutasi tidak ditemukan');
		if (batch.status !== 'draf') throw new ActionError('Batch impor sudah diproses');

		const rows = await db
			.select()
			.from(cashImportRows)
			.where(
				and(
					eq(cashImportRows.workspaceId, context.workspaceId),
					eq(cashImportRows.batchId, params.batchId)
				)
			)
			.orderBy(cashImportRows.rowNo)
			.for('update');

		const readyRows = rows.filter(
			(r) => r.rowStatus === 'siap' && r.trxDate && r.direction && r.amountIdr && r.description
		);
		if (readyRows.length === 0)
			throw new ActionError('Tidak ada baris berstatus Siap untuk diimpor');

		await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`kas:${context.workspaceId}`}))`);
		const seqRow = await db.execute<{ seq: number }>(sql`
			SELECT COALESCE(MAX(seq), 0) AS seq FROM cash_transactions WHERE workspace_id = ${context.workspaceId}
		`);
		let currentSeq = Number(seqRow.rows[0].seq);
		const prov = provenance(context);

		let importedCount = 0;
		let duplicateSkipped = 0;

		for (const row of readyRows) {
			const nextSeq = currentSeq + 1;
			const number = `KAS-${String(nextSeq).padStart(4, '0')}`;
			const inserted = await db.execute<{ id: string }>(sql`
				INSERT INTO cash_transactions (
					workspace_id, seq, number, account_id, direction, trx_kind,
					amount_idr, trx_date, external_ref, description, status,
					import_batch_id, dedup_key,
					created_by_type, created_by_id, created_by_proposal_id
				) VALUES (
					${context.workspaceId},
					${nextSeq},
					${number},
					${batch.accountId},
					${row.direction},
					'impor_mutasi',
					${row.amountIdr},
					${row.trxDate}::date,
					${row.externalRef},
					${row.description},
					'draf',
					${batch.id},
					${row.dedupKey},
					${prov.createdByType},
					${prov.createdById},
					${prov.createdByProposalId}
				)
				ON CONFLICT (workspace_id, account_id, dedup_key)
				WHERE dedup_key IS NOT NULL AND status <> 'dibatalkan'
				DO NOTHING
				RETURNING id
			`);
			if (inserted.rows[0]) {
				currentSeq = nextSeq;
				importedCount += 1;
				await db
					.update(cashImportRows)
					.set({ rowStatus: 'diimpor', errorReason: null })
					.where(
						and(eq(cashImportRows.workspaceId, context.workspaceId), eq(cashImportRows.id, row.id))
					);
			} else {
				duplicateSkipped += 1;
				await db
					.update(cashImportRows)
					.set({ rowStatus: 'duplikat', errorReason: 'Transaksi sudah pernah diimpor' })
					.where(
						and(eq(cashImportRows.workspaceId, context.workspaceId), eq(cashImportRows.id, row.id))
					);
			}
		}

		if (importedCount > 0) {
			await bumpCashAccountVersion(db, context.workspaceId, batch.accountId);
		}

		await db
			.update(cashImportBatches)
			.set({
				status: 'selesai',
				validRows: importedCount,
				skippedRows: batch.skippedRows + duplicateSkipped,
				importedCount,
				version: sql`${cashImportBatches.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashImportBatches.workspaceId, context.workspaceId),
					eq(cashImportBatches.id, batch.id)
				)
			);

		return {
			entityType: 'cash_import_batch',
			entityId: batch.id,
			before: { status: 'draf', importedCount: 0 },
			after: { status: 'selesai', importedCount, skippedDuplicates: duplicateSkipped }
		};
	}
});

const signedBalanceIdr = z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000);

const cashReconciliationStart = define({
	type: 'cash_reconciliation.start',
	risk: 'R1',
	schema: z
		.object({
			accountId: z.uuid(),
			periodStart: z.iso.date(),
			periodEnd: z.iso.date(),
			statementEndingBalanceIdr: signedBalanceIdr
		})
		.strict()
		.refine((v) => v.periodEnd >= v.periodStart, { path: ['periodEnd'] }),
	describe: async (params, db) => {
		const [acc] = await db
			.select({ name: cashAccounts.name })
			.from(cashAccounts)
			.where(eq(cashAccounts.id, params.accountId));
		return {
			summary: `Mulai rekonsiliasi ${acc?.name ?? 'rekening'} (${params.periodStart} s.d. ${params.periodEnd})`,
			impacts: ['Membuka sesi draf pencocokan e-statement. Saldo buku belum terkunci.']
		};
	},
	baseTargets: (params) => [{ table: 'cash_accounts', id: params.accountId }],
	execute: async (db, params, context) => {
		const [account] = await db
			.select({ id: cashAccounts.id, archivedAt: cashAccounts.archivedAt })
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, params.accountId)
				)
			)
			.for('update');
		if (!account || account.archivedAt)
			throw new ActionError('Rekening kas tidak ditemukan atau sudah diarsipkan');

		const prov = provenance(context);
		const inserted = await db.execute<{ id: string }>(sql`
			INSERT INTO cash_reconciliations (
				workspace_id, account_id, period_start, period_end,
				statement_ending_balance_idr,
				created_by_type, created_by_id, created_by_proposal_id
			) VALUES (
				${context.workspaceId},
				${params.accountId},
				${params.periodStart}::date,
				${params.periodEnd}::date,
				${params.statementEndingBalanceIdr},
				${prov.createdByType},
				${prov.createdById},
				${prov.createdByProposalId}
			)
			ON CONFLICT (workspace_id, account_id)
			WHERE status = 'draf'
			DO NOTHING
			RETURNING id
		`);
		const row = inserted.rows[0];
		if (!row) throw new ActionError('Rekening ini sudah memiliki sesi rekonsiliasi berstatus Draf');

		return {
			entityType: 'cash_reconciliation',
			entityId: row.id,
			before: null,
			after: {
				accountId: params.accountId,
				periodStart: params.periodStart,
				periodEnd: params.periodEnd,
				statementEndingBalanceIdr: params.statementEndingBalanceIdr,
				status: 'draf'
			}
		};
	}
});

const cashReconciliationToggle = define({
	type: 'cash_reconciliation.toggle',
	risk: 'R1',
	schema: z
		.object({
			reconciliationId: z.uuid(),
			transactionId: z.uuid(),
			checked: z.boolean()
		})
		.strict(),
	describe: async (params, db) => {
		const [trx] = await db
			.select({ number: cashTransactions.number })
			.from(cashTransactions)
			.where(eq(cashTransactions.id, params.transactionId));
		return {
			summary: `${params.checked ? 'Tandai cocok' : 'Lepas tanda'} ${trx?.number ?? 'transaksi'} pada rekonsiliasi`,
			impacts: ['Memperbarui daftar item tercentang pada sesi rekonsiliasi Draf.']
		};
	},
	resolveBaseTargets: async (params, db) => {
		const [rec] = await db
			.select({ accountId: cashReconciliations.accountId })
			.from(cashReconciliations)
			.where(eq(cashReconciliations.id, params.reconciliationId));
		return [
			...(rec ? [{ table: 'cash_accounts' as const, id: rec.accountId }] : []),
			{ table: 'cash_reconciliations' as const, id: params.reconciliationId },
			{ table: 'cash_transactions' as const, id: params.transactionId }
		];
	},
	execute: async (db, params, context) => {
		const [recMeta] = await db
			.select({ accountId: cashReconciliations.accountId })
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, params.reconciliationId)
				)
			);
		if (!recMeta) throw new ActionError('Sesi rekonsiliasi tidak ditemukan');

		await db
			.select({ id: cashAccounts.id })
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, recMeta.accountId)
				)
			)
			.for('update');

		const [rec] = await db
			.select()
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, params.reconciliationId)
				)
			)
			.for('update');
		if (!rec) throw new ActionError('Sesi rekonsiliasi tidak ditemukan');
		if (rec.status !== 'draf')
			throw new ActionError('Hanya sesi rekonsiliasi Draf yang dapat diubah');

		const [trx] = await db
			.select()
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.id, params.transactionId)
				)
			)
			.for('update');
		if (!trx) throw new ActionError('Transaksi kas tidak ditemukan');
		if (trx.accountId !== rec.accountId)
			throw new ActionError('Transaksi bukan milik rekening sesi rekonsiliasi ini');
		if (trx.status !== 'terbit')
			throw new ActionError('Hanya transaksi berstatus Terbit yang dapat direkonsiliasi');
		if (trx.reconciliationId)
			throw new ActionError('Transaksi sudah masuk ke rekonsiliasi lain yang selesai');
		if (trx.trxDate > rec.periodEnd)
			throw new ActionError('Tanggal transaksi melewati akhir periode rekonsiliasi');

		if (params.checked) {
			await db
				.insert(cashReconciliationItems)
				.values({
					workspaceId: context.workspaceId,
					reconciliationId: rec.id,
					transactionId: trx.id,
					accountId: rec.accountId
				})
				.onConflictDoNothing();
		} else {
			await db
				.delete(cashReconciliationItems)
				.where(
					and(
						eq(cashReconciliationItems.workspaceId, context.workspaceId),
						eq(cashReconciliationItems.reconciliationId, rec.id),
						eq(cashReconciliationItems.transactionId, trx.id)
					)
				);
		}

		await db
			.update(cashReconciliations)
			.set({ version: sql`${cashReconciliations.version} + 1`, updatedAt: sql`now()` })
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, rec.id)
				)
			);

		return {
			entityType: 'cash_reconciliation',
			entityId: rec.id,
			before: { checked: !params.checked, transactionId: trx.id },
			after: { checked: params.checked, transactionId: trx.id }
		};
	}
});

const cashReconciliationCancel = define({
	type: 'cash_reconciliation.cancel',
	risk: 'R1',
	schema: z.object({ reconciliationId: z.uuid() }).strict(),
	describe: () => ({
		summary: 'Batalkan sesi rekonsiliasi Draf',
		impacts: ['Membatalkan draf pencocokan tanpa menandai transaksi sebagai terekonsiliasi.']
	}),
	resolveBaseTargets: async (params, db) => {
		const [rec] = await db
			.select({ accountId: cashReconciliations.accountId })
			.from(cashReconciliations)
			.where(eq(cashReconciliations.id, params.reconciliationId));
		return [
			...(rec ? [{ table: 'cash_accounts' as const, id: rec.accountId }] : []),
			{ table: 'cash_reconciliations' as const, id: params.reconciliationId }
		];
	},
	execute: async (db, params, context) => {
		const [recMeta] = await db
			.select({ accountId: cashReconciliations.accountId })
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, params.reconciliationId)
				)
			);
		if (!recMeta) throw new ActionError('Sesi rekonsiliasi tidak ditemukan');

		await db
			.select({ id: cashAccounts.id })
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, recMeta.accountId)
				)
			)
			.for('update');

		const [rec] = await db
			.select()
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, params.reconciliationId)
				)
			)
			.for('update');
		if (!rec) throw new ActionError('Sesi rekonsiliasi tidak ditemukan');
		if (rec.status !== 'draf')
			throw new ActionError('Hanya sesi rekonsiliasi Draf yang dapat dibatalkan');

		await db
			.delete(cashReconciliationItems)
			.where(
				and(
					eq(cashReconciliationItems.workspaceId, context.workspaceId),
					eq(cashReconciliationItems.reconciliationId, rec.id)
				)
			);

		await db
			.update(cashReconciliations)
			.set({
				status: 'dibatalkan',
				version: sql`${cashReconciliations.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, rec.id)
				)
			);

		return {
			entityType: 'cash_reconciliation',
			entityId: rec.id,
			before: { status: 'draf' },
			after: { status: 'dibatalkan' }
		};
	}
});

const cashReconciliationComplete = define({
	type: 'cash_reconciliation.complete',
	risk: 'R2',
	schema: z.object({ reconciliationId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [rec] = await db
			.select({
				periodStart: cashReconciliations.periodStart,
				periodEnd: cashReconciliations.periodEnd
			})
			.from(cashReconciliations)
			.where(eq(cashReconciliations.id, params.reconciliationId));
		return {
			summary: `Selesaikan rekonsiliasi (${rec?.periodStart ?? ''} s.d. ${rec?.periodEnd ?? ''})`,
			impacts: [
				'Mengunci seluruh transaksi tercentang dengan tanda rekonsiliasi (tidak dapat dibatalkan lagi).',
				'Memerlukan selisih tepat Rp0 terhadap saldo akhir e-statement.'
			]
		};
	},
	resolveBaseTargets: async (params, db) => {
		const [rec] = await db
			.select({ accountId: cashReconciliations.accountId })
			.from(cashReconciliations)
			.where(eq(cashReconciliations.id, params.reconciliationId));
		const items = await db
			.select({ transactionId: cashReconciliationItems.transactionId })
			.from(cashReconciliationItems)
			.where(eq(cashReconciliationItems.reconciliationId, params.reconciliationId));
		const trxIds = [...new Set(items.map((i) => i.transactionId))].sort();
		return [
			...(rec ? [{ table: 'cash_accounts' as const, id: rec.accountId }] : []),
			{ table: 'cash_reconciliations' as const, id: params.reconciliationId },
			...trxIds.map((id) => ({ table: 'cash_transactions' as const, id }))
		];
	},
	execute: async (db, params, context) => {
		const [recMeta] = await db
			.select({ accountId: cashReconciliations.accountId })
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, params.reconciliationId)
				)
			);
		if (!recMeta) throw new ActionError('Sesi rekonsiliasi tidak ditemukan');

		const [account] = await db
			.select({
				id: cashAccounts.id,
				openingBalanceIdr: cashAccounts.openingBalanceIdr,
				archivedAt: cashAccounts.archivedAt
			})
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, recMeta.accountId)
				)
			)
			.for('update');
		if (!account || account.archivedAt)
			throw new ActionError('Rekening kas tidak ditemukan atau sudah diarsipkan');

		const [rec] = await db
			.select()
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, params.reconciliationId)
				)
			)
			.for('update');
		if (!rec) throw new ActionError('Sesi rekonsiliasi tidak ditemukan');
		if (rec.status !== 'draf')
			throw new ActionError('Hanya sesi rekonsiliasi Draf yang dapat diselesaikan');

		const items = await db
			.select({ transactionId: cashReconciliationItems.transactionId })
			.from(cashReconciliationItems)
			.where(
				and(
					eq(cashReconciliationItems.workspaceId, context.workspaceId),
					eq(cashReconciliationItems.reconciliationId, rec.id)
				)
			);
		const trxIds = [...new Set(items.map((i) => i.transactionId))].sort();

		const lockedTrxs =
			trxIds.length > 0
				? await db
						.select()
						.from(cashTransactions)
						.where(
							and(
								eq(cashTransactions.workspaceId, context.workspaceId),
								inArray(cashTransactions.id, trxIds)
							)
						)
						.orderBy(cashTransactions.id)
						.for('update')
				: [];
		if (lockedTrxs.length !== trxIds.length)
			throw new ActionError('Sebagian transaksi tercentang tidak ditemukan');

		let checkedNetIdr = 0;
		for (const trx of lockedTrxs) {
			if (trx.accountId !== rec.accountId)
				throw new ActionError('Transaksi tercentang tidak cocok dengan rekening rekonsiliasi');
			if (trx.status !== 'terbit')
				throw new ActionError('Ada transaksi tercentang yang tidak berstatus Terbit');
			if (trx.reconciliationId)
				throw new ActionError('Ada transaksi tercentang yang sudah direkonsiliasi');
			if (trx.trxDate > rec.periodEnd)
				throw new ActionError('Ada transaksi tercentang yang melewati periode rekonsiliasi');
			checkedNetIdr += trx.direction === 'masuk' ? trx.amountIdr : -trx.amountIdr;
		}

		const sums = await db.execute<{ prior_reconciled_net: string; book_net: string }>(sql`
			SELECT
				COALESCE(SUM(CASE WHEN direction = 'masuk' THEN amount_idr ELSE -amount_idr END)
					FILTER (WHERE reconciliation_id IS NOT NULL), 0)::text AS prior_reconciled_net,
				COALESCE(SUM(CASE WHEN direction = 'masuk' THEN amount_idr ELSE -amount_idr END), 0)::text AS book_net
			FROM cash_transactions
			WHERE workspace_id = ${context.workspaceId}
				AND account_id = ${rec.accountId}
				AND status = 'terbit'
				AND trx_date <= ${rec.periodEnd}::date
		`);
		const openingReconciledBalanceIdr =
			account.openingBalanceIdr + Number(sums.rows[0].prior_reconciled_net);
		const bookEndingBalanceIdr = account.openingBalanceIdr + Number(sums.rows[0].book_net);
		const reconciledTotalIdr = openingReconciledBalanceIdr + checkedNetIdr;
		const diffIdr = rec.statementEndingBalanceIdr - reconciledTotalIdr;

		if (diffIdr !== 0)
			throw new ActionError(
				`Selisih rekonsiliasi masih ${rupiah(diffIdr)}; harus tepat Rp0 untuk menyelesaikan`
			);

		if (trxIds.length > 0) {
			await db
				.update(cashTransactions)
				.set({
					reconciliationId: rec.id,
					reconciledAt: sql`now()`,
					version: sql`${cashTransactions.version} + 1`,
					updatedAt: sql`now()`
				})
				.where(
					and(
						eq(cashTransactions.workspaceId, context.workspaceId),
						inArray(cashTransactions.id, trxIds)
					)
				);
		}

		await db
			.update(cashReconciliations)
			.set({
				status: 'selesai',
				bookEndingBalanceIdr,
				completedAt: sql`now()`,
				version: sql`${cashReconciliations.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, rec.id)
				)
			);
		await bumpCashAccountVersion(db, context.workspaceId, rec.accountId);

		return {
			entityType: 'cash_reconciliation',
			entityId: rec.id,
			before: { status: 'draf', reconciledCount: 0 },
			after: {
				status: 'selesai',
				reconciledCount: trxIds.length,
				statementEndingBalanceIdr: rec.statementEndingBalanceIdr,
				bookEndingBalanceIdr
			}
		};
	}
});

export const cashActions: ActionDefinition[] = [
	cashAccountCreate,
	cashAccountArchive,
	cashCategoryCreate,
	cashCategoryArchive,
	cashTransactionCreateDraft,
	cashTransactionRecordIn,
	cashTransactionRecordOut,
	cashTransactionCategorize,
	cashTransactionMatch,
	cashTransactionVoid,
	cashImportCreate,
	cashImportCancel,
	cashImportCommit,
	cashReconciliationStart,
	cashReconciliationToggle,
	cashReconciliationCancel,
	cashReconciliationComplete
];
