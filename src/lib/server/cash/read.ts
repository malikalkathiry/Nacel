import { and, asc, desc, eq, gte, ilike, isNull, lte, or, sql } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import {
	cashAccountBalances,
	cashAccounts,
	cashCategories,
	cashImportBatches,
	cashImportRows,
	cashReconciliationItems,
	cashReconciliations,
	cashTransactions,
	purchaseOrders,
	salesOrders
} from '../db/schema.js';
import type {
	CashAccountType,
	CashCategoryKind,
	CashTransactionKind,
	CashTransactionStatus
} from '../../cash/ledger.js';

export const CASH_TRANSACTIONS_LIMIT = 200;

const escapeLike = (value: string) => value.replace(/[\\%_]/g, '\\$&');

export type CashAccountSummary = {
	id: string;
	name: string;
	accountType: CashAccountType;
	accountNumberLast4: string | null;
	openingBalanceIdr: number;
	postedInIdr: number;
	postedOutIdr: number;
	balanceIdr: number;
	uncategorizedCount: number;
	version: number;
};

export async function listCashAccounts(db: Database): Promise<CashAccountSummary[]> {
	const rows = await db
		.select({
			id: cashAccounts.id,
			name: cashAccounts.name,
			accountType: cashAccounts.accountType,
			accountNumberLast4: cashAccounts.accountNumberLast4,
			openingBalanceIdr: cashAccounts.openingBalanceIdr,
			postedInIdr: cashAccountBalances.postedInIdr,
			postedOutIdr: cashAccountBalances.postedOutIdr,
			balanceIdr: cashAccountBalances.balanceIdr,
			uncategorizedCount: cashAccountBalances.uncategorizedCount,
			version: cashAccounts.version
		})
		.from(cashAccounts)
		.innerJoin(
			cashAccountBalances,
			and(
				eq(cashAccountBalances.workspaceId, cashAccounts.workspaceId),
				eq(cashAccountBalances.accountId, cashAccounts.id)
			)
		)
		.where(isNull(cashAccounts.archivedAt))
		.orderBy(asc(cashAccounts.createdAt), asc(cashAccounts.name));

	return rows.map((row) => ({
		...row,
		accountType: row.accountType as CashAccountType
	}));
}

export async function listCashCategories(
	db: Database,
	filters: { kind?: CashCategoryKind; includeArchived?: boolean } = {}
) {
	const conditions = [];
	if (!filters.includeArchived) conditions.push(isNull(cashCategories.archivedAt));
	if (filters.kind) conditions.push(eq(cashCategories.kind, filters.kind));
	const rows = await db
		.select({
			id: cashCategories.id,
			name: cashCategories.name,
			kind: cashCategories.kind,
			archivedAt: cashCategories.archivedAt,
			version: cashCategories.version
		})
		.from(cashCategories)
		.where(conditions.length > 0 ? and(...conditions) : undefined)
		.orderBy(asc(cashCategories.kind), asc(cashCategories.name));
	return rows.map((row) => ({
		...row,
		kind: row.kind as CashCategoryKind
	}));
}

export type CashTransactionFilters = {
	accountId?: string;
	tab?: 'semua' | 'belum';
	status?: CashTransactionStatus;
	direction?: 'masuk' | 'keluar';
	query?: string;
	from?: string;
	to?: string;
	limit?: number;
};

export type CashTransactionItem = {
	id: string;
	number: string;
	accountId: string;
	accountName: string;
	categoryId: string | null;
	categoryName: string | null;
	direction: 'masuk' | 'keluar';
	trxKind: CashTransactionKind;
	amountIdr: number;
	trxDate: string;
	externalRef: string | null;
	description: string;
	status: CashTransactionStatus;
	reconciliationId: string | null;
	matchedTransactionId: string | null;
	salesOrderId: string | null;
	purchaseOrderId: string | null;
	runningBalanceIdr: number | null;
	version: number;
};

export async function listCashTransactions(
	db: Database,
	filters: CashTransactionFilters = {}
): Promise<CashTransactionItem[]> {
	const limit = Math.max(
		1,
		Math.min(filters.limit ?? CASH_TRANSACTIONS_LIMIT, CASH_TRANSACTIONS_LIMIT)
	);
	const conditions = [];
	if (filters.accountId) conditions.push(eq(cashTransactions.accountId, filters.accountId));
	if (filters.tab === 'belum') conditions.push(eq(cashTransactions.status, 'draf'));
	if (filters.status) conditions.push(eq(cashTransactions.status, filters.status));
	if (filters.direction) conditions.push(eq(cashTransactions.direction, filters.direction));
	if (filters.from) conditions.push(gte(cashTransactions.trxDate, filters.from));
	if (filters.to) conditions.push(lte(cashTransactions.trxDate, filters.to));
	const term = filters.query?.trim();
	if (term) {
		const pattern = `%${escapeLike(term)}%`;
		conditions.push(
			or(
				ilike(cashTransactions.number, pattern),
				ilike(cashTransactions.description, pattern),
				ilike(cashTransactions.externalRef, pattern)
			)
		);
	}

	const rows = await db
		.select({
			id: cashTransactions.id,
			seq: cashTransactions.seq,
			number: cashTransactions.number,
			accountId: cashTransactions.accountId,
			accountName: cashAccounts.name,
			openingBalanceIdr: cashAccounts.openingBalanceIdr,
			categoryId: cashTransactions.categoryId,
			categoryName: cashCategories.name,
			direction: cashTransactions.direction,
			trxKind: cashTransactions.trxKind,
			amountIdr: cashTransactions.amountIdr,
			trxDate: cashTransactions.trxDate,
			externalRef: cashTransactions.externalRef,
			description: cashTransactions.description,
			status: cashTransactions.status,
			reconciliationId: cashTransactions.reconciliationId,
			matchedTransactionId: cashTransactions.matchedTransactionId,
			salesOrderId: cashTransactions.salesOrderId,
			purchaseOrderId: cashTransactions.purchaseOrderId,
			version: cashTransactions.version
		})
		.from(cashTransactions)
		.innerJoin(
			cashAccounts,
			and(
				eq(cashAccounts.workspaceId, cashTransactions.workspaceId),
				eq(cashAccounts.id, cashTransactions.accountId)
			)
		)
		.leftJoin(
			cashCategories,
			and(
				eq(cashCategories.workspaceId, cashTransactions.workspaceId),
				eq(cashCategories.id, cashTransactions.categoryId)
			)
		)
		.where(conditions.length > 0 ? and(...conditions) : undefined)
		.orderBy(desc(cashTransactions.trxDate), desc(cashTransactions.seq), desc(cashTransactions.id))
		.limit(limit);

	if (rows.length === 0) return [];

	const runningMap = new Map<string, number>();
	const postedRes = await db.execute<{ id: string; running_balance_idr: string }>(sql`
		SELECT
			t.id,
			(
				a.opening_balance_idr
				+ SUM(CASE WHEN t.direction = 'masuk' THEN t.amount_idr ELSE -t.amount_idr END)
					OVER (PARTITION BY t.workspace_id, t.account_id ORDER BY t.trx_date ASC, t.seq ASC, t.id ASC)
			)::text AS running_balance_idr
		FROM cash_transactions t
		INNER JOIN cash_accounts a
			ON a.workspace_id = t.workspace_id AND a.id = t.account_id
		WHERE t.status = 'terbit'
	`);
	for (const r of postedRes.rows) {
		runningMap.set(r.id, Number(r.running_balance_idr));
	}

	return rows.map((row) => ({
		id: row.id,
		number: row.number,
		accountId: row.accountId,
		accountName: row.accountName,
		categoryId: row.categoryId,
		categoryName: row.categoryName,
		direction: row.direction as 'masuk' | 'keluar',
		trxKind: row.trxKind as CashTransactionKind,
		amountIdr: row.amountIdr,
		trxDate: row.trxDate,
		externalRef: row.externalRef,
		description: row.description,
		status: row.status as CashTransactionStatus,
		reconciliationId: row.reconciliationId,
		matchedTransactionId: row.matchedTransactionId,
		salesOrderId: row.salesOrderId,
		purchaseOrderId: row.purchaseOrderId,
		runningBalanceIdr: row.status === 'terbit' ? (runningMap.get(row.id) ?? null) : null,
		version: row.version
	}));
}

export async function listCashPageData(db: Database, filters: CashTransactionFilters = {}) {
	const [accounts, categories, transactions, countRows, postedForMatch, orders, pos] =
		await Promise.all([
			listCashAccounts(db),
			listCashCategories(db),
			listCashTransactions(db, filters),
			db
				.select({
					total: sql<number>`count(*)::int`,
					uncategorized: sql<number>`count(*) FILTER (WHERE ${cashTransactions.status} = 'draf')::int`
				})
				.from(cashTransactions)
				.where(filters.accountId ? eq(cashTransactions.accountId, filters.accountId) : undefined),
			db
				.select({
					id: cashTransactions.id,
					number: cashTransactions.number,
					accountId: cashTransactions.accountId,
					direction: cashTransactions.direction,
					amountIdr: cashTransactions.amountIdr,
					trxDate: cashTransactions.trxDate,
					description: cashTransactions.description
				})
				.from(cashTransactions)
				.where(eq(cashTransactions.status, 'terbit'))
				.orderBy(desc(cashTransactions.trxDate), desc(cashTransactions.seq))
				.limit(200),
			db
				.select({
					id: salesOrders.id,
					number: salesOrders.number,
					buyerName: salesOrders.buyerName
				})
				.from(salesOrders)
				.orderBy(desc(salesOrders.seq))
				.limit(50),
			db
				.select({ id: purchaseOrders.id, number: purchaseOrders.number })
				.from(purchaseOrders)
				.orderBy(desc(purchaseOrders.seq))
				.limit(50)
		]);

	return {
		accounts,
		categories,
		transactions,
		totalCount: countRows[0]?.total ?? 0,
		uncategorizedCount: countRows[0]?.uncategorized ?? 0,
		postedForMatch,
		salesOrders: orders,
		purchaseOrders: pos
	};
}

export async function listCashImportBatches(db: Database, limit = 50) {
	const safeLimit = Math.max(1, Math.min(limit, 200));
	return db
		.select({
			id: cashImportBatches.id,
			accountId: cashImportBatches.accountId,
			accountName: cashAccounts.name,
			fileName: cashImportBatches.fileName,
			status: cashImportBatches.status,
			totalRows: cashImportBatches.totalRows,
			validRows: cashImportBatches.validRows,
			skippedRows: cashImportBatches.skippedRows,
			errorRows: cashImportBatches.errorRows,
			importedCount: cashImportBatches.importedCount,
			createdAt: cashImportBatches.createdAt
		})
		.from(cashImportBatches)
		.innerJoin(
			cashAccounts,
			and(
				eq(cashAccounts.workspaceId, cashImportBatches.workspaceId),
				eq(cashAccounts.id, cashImportBatches.accountId)
			)
		)
		.orderBy(desc(cashImportBatches.createdAt))
		.limit(safeLimit);
}

export async function getCashImportBatch(db: Database, batchId: string) {
	const [batch] = await db
		.select({
			id: cashImportBatches.id,
			accountId: cashImportBatches.accountId,
			accountName: cashAccounts.name,
			fileName: cashImportBatches.fileName,
			status: cashImportBatches.status,
			totalRows: cashImportBatches.totalRows,
			validRows: cashImportBatches.validRows,
			skippedRows: cashImportBatches.skippedRows,
			errorRows: cashImportBatches.errorRows,
			importedCount: cashImportBatches.importedCount,
			version: cashImportBatches.version,
			createdAt: cashImportBatches.createdAt
		})
		.from(cashImportBatches)
		.innerJoin(
			cashAccounts,
			and(
				eq(cashAccounts.workspaceId, cashImportBatches.workspaceId),
				eq(cashAccounts.id, cashImportBatches.accountId)
			)
		)
		.where(eq(cashImportBatches.id, batchId));
	if (!batch) return null;

	const rows = await db
		.select({
			id: cashImportRows.id,
			rowNo: cashImportRows.rowNo,
			trxDate: cashImportRows.trxDate,
			direction: cashImportRows.direction,
			amountIdr: cashImportRows.amountIdr,
			externalRef: cashImportRows.externalRef,
			description: cashImportRows.description,
			rowStatus: cashImportRows.rowStatus,
			errorReason: cashImportRows.errorReason
		})
		.from(cashImportRows)
		.where(eq(cashImportRows.batchId, batchId))
		.orderBy(asc(cashImportRows.rowNo));

	return { ...batch, rows };
}

export async function listCashReconciliations(db: Database, accountId?: string, limit = 50) {
	const safeLimit = Math.max(1, Math.min(limit, 200));
	return db
		.select({
			id: cashReconciliations.id,
			accountId: cashReconciliations.accountId,
			accountName: cashAccounts.name,
			periodStart: cashReconciliations.periodStart,
			periodEnd: cashReconciliations.periodEnd,
			statementEndingBalanceIdr: cashReconciliations.statementEndingBalanceIdr,
			bookEndingBalanceIdr: cashReconciliations.bookEndingBalanceIdr,
			status: cashReconciliations.status,
			completedAt: cashReconciliations.completedAt,
			version: cashReconciliations.version,
			createdAt: cashReconciliations.createdAt
		})
		.from(cashReconciliations)
		.innerJoin(
			cashAccounts,
			and(
				eq(cashAccounts.workspaceId, cashReconciliations.workspaceId),
				eq(cashAccounts.id, cashReconciliations.accountId)
			)
		)
		.where(accountId ? eq(cashReconciliations.accountId, accountId) : undefined)
		.orderBy(desc(cashReconciliations.createdAt))
		.limit(safeLimit);
}

export async function getCashReconciliationDetail(db: Database, reconciliationId: string) {
	const [rec] = await db
		.select({
			id: cashReconciliations.id,
			accountId: cashReconciliations.accountId,
			accountName: cashAccounts.name,
			openingBalanceIdr: cashAccounts.openingBalanceIdr,
			periodStart: cashReconciliations.periodStart,
			periodEnd: cashReconciliations.periodEnd,
			statementEndingBalanceIdr: cashReconciliations.statementEndingBalanceIdr,
			bookEndingBalanceIdr: cashReconciliations.bookEndingBalanceIdr,
			status: cashReconciliations.status,
			completedAt: cashReconciliations.completedAt,
			version: cashReconciliations.version,
			createdAt: cashReconciliations.createdAt
		})
		.from(cashReconciliations)
		.innerJoin(
			cashAccounts,
			and(
				eq(cashAccounts.workspaceId, cashReconciliations.workspaceId),
				eq(cashAccounts.id, cashReconciliations.accountId)
			)
		)
		.where(eq(cashReconciliations.id, reconciliationId));
	if (!rec) return null;

	const checkedRows = await db
		.select({ transactionId: cashReconciliationItems.transactionId })
		.from(cashReconciliationItems)
		.where(eq(cashReconciliationItems.reconciliationId, rec.id));
	const checkedSet = new Set(checkedRows.map((r) => r.transactionId));

	const candidateRows = await db
		.select({
			id: cashTransactions.id,
			number: cashTransactions.number,
			trxDate: cashTransactions.trxDate,
			direction: cashTransactions.direction,
			trxKind: cashTransactions.trxKind,
			categoryName: cashCategories.name,
			description: cashTransactions.description,
			externalRef: cashTransactions.externalRef,
			amountIdr: cashTransactions.amountIdr,
			reconciliationId: cashTransactions.reconciliationId
		})
		.from(cashTransactions)
		.leftJoin(
			cashCategories,
			and(
				eq(cashCategories.workspaceId, cashTransactions.workspaceId),
				eq(cashCategories.id, cashTransactions.categoryId)
			)
		)
		.where(
			and(
				eq(cashTransactions.accountId, rec.accountId),
				eq(cashTransactions.status, 'terbit'),
				lte(cashTransactions.trxDate, rec.periodEnd)
			)
		)
		.orderBy(asc(cashTransactions.trxDate), asc(cashTransactions.seq));

	let priorReconciledNet = 0;
	let bookNet = 0;
	let checkedNetIdr = 0;
	const items: {
		id: string;
		number: string;
		trxDate: string;
		direction: 'masuk' | 'keluar';
		categoryName: string | null;
		description: string;
		externalRef: string | null;
		amountIdr: number;
		checked: boolean;
	}[] = [];

	for (const row of candidateRows) {
		const signed = row.direction === 'masuk' ? row.amountIdr : -row.amountIdr;
		bookNet += signed;
		if (row.reconciliationId && row.reconciliationId !== rec.id) {
			priorReconciledNet += signed;
			continue;
		}
		const checked =
			rec.status === 'selesai' ? row.reconciliationId === rec.id : checkedSet.has(row.id);
		if (checked) checkedNetIdr += signed;
		items.push({
			id: row.id,
			number: row.number,
			trxDate: row.trxDate,
			direction: row.direction as 'masuk' | 'keluar',
			categoryName: row.categoryName,
			description: row.description,
			externalRef: row.externalRef,
			amountIdr: row.amountIdr,
			checked
		});
	}

	const openingReconciledBalanceIdr = rec.openingBalanceIdr + priorReconciledNet;
	const reconciledBookBalanceIdr = openingReconciledBalanceIdr + checkedNetIdr;
	const computedBookEndingBalanceIdr = rec.openingBalanceIdr + bookNet;
	const diffIdr = rec.statementEndingBalanceIdr - reconciledBookBalanceIdr;

	return {
		...rec,
		openingReconciledBalanceIdr,
		checkedNetIdr,
		reconciledBookBalanceIdr,
		computedBookEndingBalanceIdr,
		diffIdr,
		checkedCount: items.filter((i) => i.checked).length,
		eligibleCount: items.length,
		items
	};
}
