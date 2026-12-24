import { and, asc, desc, eq, gte, ilike, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import {
	channelListings,
	contactIdentities,
	contacts,
	products,
	salesImportBatches,
	salesImportRows,
	salesOrderLines,
	salesOrders,
	stockLocations,
	stockMovements
} from '../db/schema.js';
import {
	salesChannels,
	salesOrderStatuses,
	type SalesChannel,
	type SalesOrderStatus
} from '../../sales/orders.js';

export const SALES_ORDERS_LIMIT = 200;

export type SalesOrderListFilters = {
	query?: string;
	channel?: string;
	status?: string;
	from?: string;
	to?: string;
	limit?: number;
};

const escapeLike = (value: string) => value.replace(/[\\%_]/g, '\\$&');

function salesOrderWhere(filters: SalesOrderListFilters) {
	const conditions = [];
	const term = filters.query?.trim();
	if (term) {
		const pattern = `%${escapeLike(term)}%`;
		conditions.push(
			or(
				ilike(salesOrders.number, pattern),
				ilike(salesOrders.externalRef, pattern),
				ilike(salesOrders.buyerName, pattern)
			)
		);
	}
	if (filters.channel && (salesChannels as readonly string[]).includes(filters.channel)) {
		conditions.push(eq(salesOrders.channel, filters.channel));
	}
	if (filters.status && (salesOrderStatuses as readonly string[]).includes(filters.status)) {
		conditions.push(eq(salesOrders.status, filters.status));
	}
	if (filters.from) conditions.push(gte(salesOrders.orderedOn, filters.from));
	if (filters.to) conditions.push(lte(salesOrders.orderedOn, filters.to));
	return conditions.length > 0 ? and(...conditions) : undefined;
}

export async function listSalesOrders(db: Database, filters: SalesOrderListFilters = {}) {
	const limit = Math.max(1, Math.min(filters.limit ?? SALES_ORDERS_LIMIT, SALES_ORDERS_LIMIT));
	return db
		.select({
			id: salesOrders.id,
			number: salesOrders.number,
			channel: salesOrders.channel as unknown as typeof salesOrders.channel & {
				_: { data: SalesChannel };
			},
			externalRef: salesOrders.externalRef,
			contactId: salesOrders.contactId,
			buyerName: salesOrders.buyerName,
			buyerPhone: salesOrders.buyerPhone,
			buyerHandle: salesOrders.buyerHandle,
			buyerCensored: salesOrders.buyerCensored,
			status: salesOrders.status as unknown as typeof salesOrders.status & {
				_: { data: SalesOrderStatus };
			},
			totalIdr: salesOrders.totalIdr,
			orderedOn: salesOrders.orderedOn,
			targetOn: salesOrders.targetOn,
			createdAt: salesOrders.createdAt,
			totalQty: sql<string>`coalesce(sum(${salesOrderLines.qty} - ${salesOrderLines.canceledQty}), 0)::text`,
			totalShippedQty: sql<string>`coalesce(sum(${salesOrderLines.shippedQty}), 0)::text`
		})
		.from(salesOrders)
		.leftJoin(salesOrderLines, eq(salesOrderLines.orderId, salesOrders.id))
		.where(salesOrderWhere(filters))
		.groupBy(salesOrders.workspaceId, salesOrders.id)
		.orderBy(desc(salesOrders.seq))
		.limit(limit);
}

export async function listSalesOrdersPage(db: Database, filters: SalesOrderListFilters = {}) {
	const limit = Math.max(1, Math.min(filters.limit ?? SALES_ORDERS_LIMIT, SALES_ORDERS_LIMIT));
	const where = salesOrderWhere(filters);
	const [counted] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(salesOrders)
		.where(where);
	const orders = await listSalesOrders(db, { ...filters, limit });
	return { orders, totalCount: counted?.count ?? 0, limit };
}

export async function getSalesOrder(db: Database, orderId: string) {
	const [order] = await db
		.select({
			id: salesOrders.id,
			number: salesOrders.number,
			channel: salesOrders.channel,
			externalRef: salesOrders.externalRef,
			contactId: salesOrders.contactId,
			contactName: contacts.name,
			buyerName: salesOrders.buyerName,
			buyerPhone: salesOrders.buyerPhone,
			buyerHandle: salesOrders.buyerHandle,
			buyerHandleKind: salesOrders.buyerHandleKind,
			buyerCensored: salesOrders.buyerCensored,
			status: salesOrders.status,
			totalIdr: salesOrders.totalIdr,
			orderedOn: salesOrders.orderedOn,
			targetOn: salesOrders.targetOn,
			note: salesOrders.note,
			version: salesOrders.version,
			courier: salesOrders.courier,
			trackingNumber: salesOrders.trackingNumber,
			shippedAt: salesOrders.shippedAt,
			marketplaceStatus: salesOrders.marketplaceStatus,
			createdAt: salesOrders.createdAt
		})
		.from(salesOrders)
		.leftJoin(contacts, eq(contacts.id, salesOrders.contactId))
		.where(eq(salesOrders.id, orderId));
	if (!order) return null;

	const lines = await db
		.select({
			id: salesOrderLines.id,
			productId: salesOrderLines.productId,
			productName: products.name,
			sku: products.sku,
			unit: products.unit,
			qty: salesOrderLines.qty,
			unitPriceIdr: salesOrderLines.unitPriceIdr,
			shippedQty: salesOrderLines.shippedQty,
			returnedQty: salesOrderLines.returnedQty,
			canceledQty: salesOrderLines.canceledQty
		})
		.from(salesOrderLines)
		.innerJoin(products, eq(products.id, salesOrderLines.productId))
		.where(eq(salesOrderLines.orderId, orderId));

	const lineIds = lines.map((line) => line.id);
	const movements =
		lineIds.length === 0
			? []
			: await db
					.select({
						id: stockMovements.id,
						soLineId: stockMovements.soLineId,
						productId: stockMovements.productId,
						productName: products.name,
						unit: products.unit,
						qtyDelta: stockMovements.qtyDelta,
						reason: stockMovements.reason,
						locationId: stockMovements.locationId,
						locationName: stockLocations.name,
						batch: stockMovements.batch,
						expiresOn: stockMovements.expiresOn,
						occurredAt: stockMovements.occurredAt
					})
					.from(stockMovements)
					.innerJoin(products, eq(products.id, stockMovements.productId))
					.leftJoin(stockLocations, eq(stockLocations.id, stockMovements.locationId))
					.where(
						and(
							inArray(stockMovements.soLineId, lineIds),
							inArray(stockMovements.reason, ['penjualan', 'retur', 'rusak'])
						)
					)
					.orderBy(desc(stockMovements.occurredAt));

	return { ...order, lines, movements };
}

export async function listSalesImportBatches(db: Database, limit = 50) {
	const safeLimit = Math.max(1, Math.min(limit, 200));
	return db
		.select({
			id: salesImportBatches.id,
			channel: salesImportBatches.channel,
			fileName: salesImportBatches.fileName,
			status: salesImportBatches.status,
			commitMode: salesImportBatches.commitMode,
			totalRows: salesImportBatches.totalRows,
			validRows: salesImportBatches.validRows,
			skippedRows: salesImportBatches.skippedRows,
			errorRows: salesImportBatches.errorRows,
			importedOrders: salesImportBatches.importedOrders,
			createdAt: salesImportBatches.createdAt
		})
		.from(salesImportBatches)
		.orderBy(desc(salesImportBatches.createdAt))
		.limit(safeLimit);
}

export async function getSalesImportBatch(db: Database, batchId: string) {
	const [batch] = await db
		.select({
			id: salesImportBatches.id,
			channel: salesImportBatches.channel,
			fileName: salesImportBatches.fileName,
			status: salesImportBatches.status,
			commitMode: salesImportBatches.commitMode,
			totalRows: salesImportBatches.totalRows,
			validRows: salesImportBatches.validRows,
			skippedRows: salesImportBatches.skippedRows,
			errorRows: salesImportBatches.errorRows,
			importedOrders: salesImportBatches.importedOrders,
			version: salesImportBatches.version,
			createdAt: salesImportBatches.createdAt
		})
		.from(salesImportBatches)
		.where(eq(salesImportBatches.id, batchId));
	if (!batch) return null;

	const rows = await db
		.select({
			id: salesImportRows.id,
			rowNo: salesImportRows.rowNo,
			externalRef: salesImportRows.externalRef,
			orderedOn: salesImportRows.orderedOn,
			buyerName: salesImportRows.buyerName,
			buyerPhone: salesImportRows.buyerPhone,
			buyerHandle: salesImportRows.buyerHandle,
			buyerCensored: salesImportRows.buyerCensored,
			skuRaw: salesImportRows.skuRaw,
			productNameRaw: salesImportRows.productNameRaw,
			productId: salesImportRows.productId,
			productName: products.name,
			qty: salesImportRows.qty,
			unitPriceIdr: salesImportRows.unitPriceIdr,
			rowStatus: salesImportRows.rowStatus,
			errorReason: salesImportRows.errorReason,
			marketplaceStatus: salesImportRows.marketplaceStatus
		})
		.from(salesImportRows)
		.leftJoin(products, eq(products.id, salesImportRows.productId))
		.where(eq(salesImportRows.batchId, batchId))
		.orderBy(asc(salesImportRows.rowNo));

	return { ...batch, rows };
}

export async function listChannelListings(db: Database) {
	return db
		.select({
			id: channelListings.id,
			channel: channelListings.channel,
			channelSku: channelListings.channelSku,
			productName: products.name,
			sku: products.sku
		})
		.from(channelListings)
		.innerJoin(products, eq(products.id, channelListings.productId))
		.orderBy(asc(channelListings.channel), asc(channelListings.channelSku))
		.limit(500);
}

export type ContactIdentityFilters = {
	contactId?: string;
	query?: string;
	channel?: string;
	limit?: number;
};

export async function listContactIdentities(db: Database, filters: ContactIdentityFilters = {}) {
	const limit = Math.max(1, Math.min(filters.limit ?? 200, 200));
	const conditions: Array<SQL | undefined> = [eq(contactIdentities.isPrimary, false)];
	if (filters.contactId) {
		conditions.push(eq(contactIdentities.contactId, filters.contactId));
	}
	const term = filters.query?.trim();
	if (term) {
		const pattern = `%${escapeLike(term)}%`;
		conditions.push(or(ilike(contactIdentities.handle, pattern), ilike(contacts.name, pattern)));
	}
	if (filters.channel && (salesChannels as readonly string[]).includes(filters.channel)) {
		conditions.push(eq(contactIdentities.channel, filters.channel));
	}

	return db
		.select({
			id: contactIdentities.id,
			contactId: contacts.id,
			contactName: contacts.name,
			contactArchivedAt: contacts.archivedAt,
			channel: contactIdentities.channel as unknown as typeof contactIdentities.channel & {
				_: { data: SalesChannel };
			},
			handle: sql<string>`ltrim(${contactIdentities.handle}, '@')`,
			verified: contactIdentities.verified,
			createdAt: contactIdentities.createdAt
		})
		.from(contactIdentities)
		.innerJoin(
			contacts,
			and(
				eq(contacts.workspaceId, contactIdentities.workspaceId),
				eq(contacts.id, contactIdentities.contactId)
			)
		)
		.where(and(...conditions))
		.orderBy(asc(contactIdentities.channel), asc(contactIdentities.handle))
		.limit(limit);
}
