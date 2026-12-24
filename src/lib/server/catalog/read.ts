import { and, asc, desc, eq, ilike, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { channelsOf } from '../channels.js';
import type { Database } from '../db/context.js';
import {
	contacts,
	deals,
	leads,
	organizations,
	posterFiles,
	posters,
	products,
	purchaseOrderLines,
	purchaseOrders,
	stockAvailable,
	stockBatches,
	stockLevels,
	stockLocations,
	stockMovements,
	supplierPrices,
	suppliers
} from '../db/schema.js';

export async function listProducts(db: Database) {
	return db
		.select({
			id: products.id,
			name: products.name,
			sku: products.sku,
			unit: products.unit,
			minStock: products.minStock,
			reorderQty: products.reorderQty,
			sellPriceIdr: products.sellPriceIdr,
			quantityOnHand: sql<string>`coalesce(${stockLevels.quantityOnHand}, 0)::text`,
			quantityAllocated: sql<string>`coalesce(${stockAvailable.quantityCommitted}, 0)::text`,
			quantityAvailable: sql<string>`coalesce(${stockAvailable.quantityAvailable}, 0)::text`
		})
		.from(products)
		.leftJoin(
			stockLevels,
			and(eq(stockLevels.workspaceId, products.workspaceId), eq(stockLevels.productId, products.id))
		)
		.leftJoin(
			stockAvailable,
			and(
				eq(stockAvailable.workspaceId, products.workspaceId),
				eq(stockAvailable.productId, products.id)
			)
		)
		.where(isNull(products.archivedAt))
		.orderBy(asc(products.name));
}

export async function listArchivedProducts(db: Database) {
	return db
		.select({
			id: products.id,
			name: products.name,
			sku: products.sku,
			unit: products.unit,
			archivedAt: products.archivedAt
		})
		.from(products)
		.where(isNotNull(products.archivedAt))
		.orderBy(desc(products.archivedAt), asc(products.name));
}

export async function countArchivedProducts(db: Database) {
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(products)
		.where(isNotNull(products.archivedAt));
	return row?.count ?? 0;
}

export async function listOrganizations(db: Database) {
	return db
		.select({
			id: organizations.id,
			name: organizations.name,
			industry: organizations.industry,
			website: organizations.website,
			notes: organizations.notes,
			version: organizations.version,
			contactCount: sql<number>`count(${contacts.id})::int`
		})
		.from(organizations)
		.leftJoin(
			contacts,
			and(
				eq(contacts.workspaceId, organizations.workspaceId),
				eq(contacts.organizationId, organizations.id),
				isNull(contacts.archivedAt)
			)
		)
		.where(isNull(organizations.archivedAt))
		.groupBy(organizations.workspaceId, organizations.id)
		.orderBy(asc(organizations.name));
}

const escapeLike = (value: string) => value.replace(/[\\%_]/g, '\\$&');

export async function listContacts(db: Database, search = '', archived = false) {
	const term = search.trim();
	const pattern = `%${escapeLike(term)}%`;
	const phoneTerm = /^[\d\s\-().+]{4,}$/.test(term)
		? term.replace(/[\s\-().]/g, '').replace(/^0/, '+62')
		: '';
	return db
		.select({
			id: contacts.id,
			name: contacts.name,
			businessName: contacts.businessName,
			phoneE164: contacts.phoneE164,
			email: contacts.email,
			source: contacts.source,
			notes: contacts.notes,
			organizationId: contacts.organizationId,
			organizationName: organizations.name,
			version: contacts.version,
			channels: channelsOf('contacts')
		})
		.from(contacts)
		.leftJoin(
			organizations,
			and(
				eq(organizations.workspaceId, contacts.workspaceId),
				eq(organizations.id, contacts.organizationId)
			)
		)
		.where(
			and(
				archived ? isNotNull(contacts.archivedAt) : isNull(contacts.archivedAt),
				term
					? or(
							ilike(contacts.name, pattern),
							ilike(contacts.businessName, pattern),
							ilike(contacts.phoneE164, pattern),
							phoneTerm ? ilike(contacts.phoneE164, `%${escapeLike(phoneTerm)}%`) : undefined,
							ilike(contacts.email, pattern),
							sql`EXISTS (SELECT 1 FROM contact_identities ci WHERE ci.workspace_id = ${contacts.workspaceId} AND ci.contact_id = ${contacts.id} AND ci.handle ILIKE ${pattern})`
						)
					: undefined
			)
		)
		.orderBy(asc(contacts.name));
}

export async function countArchivedContacts(db: Database) {
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(contacts)
		.where(isNotNull(contacts.archivedAt));
	return row?.count ?? 0;
}

export async function listLeads(db: Database) {
	return db
		.select({
			id: leads.id,
			name: leads.name,
			businessName: leads.businessName,
			phoneE164: leads.phoneE164,
			email: leads.email,
			source: leads.source,
			notes: leads.notes,
			status: leads.status,
			version: leads.version,
			channels: channelsOf('leads')
		})
		.from(leads)
		.where(isNull(leads.convertedContactId))
		.orderBy(desc(leads.createdAt));
}

export async function listDeals(db: Database) {
	return db
		.select({
			id: deals.id,
			title: deals.title,
			stage: deals.stage,
			valueIdr: deals.valueIdr,
			lostReason: deals.lostReason,
			expectedCloseDate: deals.expectedCloseDate,
			contactName: contacts.name,
			organizationName: organizations.name,
			version: deals.version
		})
		.from(deals)
		.leftJoin(
			contacts,
			and(eq(contacts.workspaceId, deals.workspaceId), eq(contacts.id, deals.contactId))
		)
		.leftJoin(
			organizations,
			and(
				eq(organizations.workspaceId, deals.workspaceId),
				eq(organizations.id, deals.organizationId)
			)
		)
		.orderBy(desc(deals.createdAt));
}

export async function listLocations(db: Database) {
	return db
		.select({
			id: stockLocations.id,
			name: stockLocations.name,
			parentId: stockLocations.parentId,
			sellable: stockLocations.sellable
		})
		.from(stockLocations)
		.orderBy(asc(stockLocations.name));
}

export async function listStockBuckets(db: Database) {
	return db
		.select({
			productId: stockBatches.productId,
			locationId: stockBatches.locationId,
			batch: stockBatches.batch,
			expiresOn: stockBatches.expiresOn,
			expired: sql<boolean>`${stockBatches.expiresOn} < workspace_today()`,
			quantityOnHand: sql<string>`${stockBatches.quantityOnHand}::text`
		})
		.from(stockBatches)
		.orderBy(asc(stockBatches.expiresOn));
}

export async function listSuppliers(db: Database) {
	return db
		.select({
			id: suppliers.id,
			name: suppliers.name,
			phoneE164: suppliers.phoneE164,
			email: suppliers.email,
			leadTimeDays: suppliers.leadTimeDays,
			channels: channelsOf('suppliers')
		})
		.from(suppliers)
		.where(isNull(suppliers.archivedAt))
		.orderBy(asc(suppliers.name));
}

export async function listPurchaseOrders(db: Database) {
	return db
		.select({
			id: purchaseOrders.id,
			number: purchaseOrders.number,
			status: purchaseOrders.status,
			totalIdr: purchaseOrders.totalIdr,
			expectedOn: purchaseOrders.expectedOn,
			supplierName: suppliers.name,
			createdAt: purchaseOrders.createdAt,
			lineCount: sql<number>`(SELECT count(*)::int FROM purchase_order_lines l WHERE l.workspace_id = ${purchaseOrders.workspaceId} AND l.po_id = ${purchaseOrders.id})`,
			receivedLines: sql<number>`(SELECT count(*)::int FROM purchase_order_lines l WHERE l.workspace_id = ${purchaseOrders.workspaceId} AND l.po_id = ${purchaseOrders.id} AND l.received_qty >= l.qty)`
		})
		.from(purchaseOrders)
		.innerJoin(
			suppliers,
			and(
				eq(suppliers.workspaceId, purchaseOrders.workspaceId),
				eq(suppliers.id, purchaseOrders.supplierId)
			)
		)
		.orderBy(desc(purchaseOrders.seq));
}

export async function getPurchaseOrder(db: Database, poId: string) {
	const [order] = await db
		.select({
			id: purchaseOrders.id,
			number: purchaseOrders.number,
			status: purchaseOrders.status,
			totalIdr: purchaseOrders.totalIdr,
			expectedOn: purchaseOrders.expectedOn,
			note: purchaseOrders.note,
			supplierName: suppliers.name,
			supplierPhone: suppliers.phoneE164
		})
		.from(purchaseOrders)
		.innerJoin(
			suppliers,
			and(
				eq(suppliers.workspaceId, purchaseOrders.workspaceId),
				eq(suppliers.id, purchaseOrders.supplierId)
			)
		)
		.where(eq(purchaseOrders.id, poId));
	if (!order) return null;
	const lines = await db
		.select({
			id: purchaseOrderLines.id,
			productName: products.name,
			unit: products.unit,
			qty: sql<string>`${purchaseOrderLines.qty}::text`,
			receivedQty: sql<string>`${purchaseOrderLines.receivedQty}::text`,
			unitPriceIdr: purchaseOrderLines.unitPriceIdr
		})
		.from(purchaseOrderLines)
		.innerJoin(
			products,
			and(
				eq(products.workspaceId, purchaseOrderLines.workspaceId),
				eq(products.id, purchaseOrderLines.productId)
			)
		)
		.where(eq(purchaseOrderLines.poId, poId))
		.orderBy(asc(products.name));
	return { ...order, lines };
}

export async function listSupplierPrices(db: Database) {
	return db
		.select({
			supplierId: supplierPrices.supplierId,
			productId: supplierPrices.productId,
			productName: products.name,
			unit: products.unit,
			unitPriceIdr: supplierPrices.unitPriceIdr,
			minQty: sql<string>`${supplierPrices.minQty}::text`
		})
		.from(supplierPrices)
		.innerJoin(
			products,
			and(
				eq(products.workspaceId, supplierPrices.workspaceId),
				eq(products.id, supplierPrices.productId)
			)
		)
		.orderBy(asc(products.name));
}

export async function listReceivedItems(db: Database) {
	return db
		.select({
			id: stockMovements.id,
			occurredAt: stockMovements.occurredAt,
			productName: products.name,
			unit: products.unit,
			qty: sql<string>`${stockMovements.qtyDelta}::text`,
			batch: stockMovements.batch,
			expiresOn: stockMovements.expiresOn,
			locationId: stockMovements.locationId,
			poNumber: purchaseOrders.number,
			supplierName: suppliers.name
		})
		.from(stockMovements)
		.innerJoin(
			purchaseOrderLines,
			and(
				eq(purchaseOrderLines.workspaceId, stockMovements.workspaceId),
				eq(purchaseOrderLines.id, stockMovements.poLineId)
			)
		)
		.innerJoin(
			purchaseOrders,
			and(
				eq(purchaseOrders.workspaceId, purchaseOrderLines.workspaceId),
				eq(purchaseOrders.id, purchaseOrderLines.poId)
			)
		)
		.innerJoin(
			suppliers,
			and(
				eq(suppliers.workspaceId, purchaseOrders.workspaceId),
				eq(suppliers.id, purchaseOrders.supplierId)
			)
		)
		.innerJoin(
			products,
			and(
				eq(products.workspaceId, stockMovements.workspaceId),
				eq(products.id, stockMovements.productId)
			)
		)
		.orderBy(desc(stockMovements.occurredAt));
}

export async function listPosters(db: Database) {
	return db
		.select({
			id: posters.id,
			title: posters.title,
			templateKey: posters.templateKey,
			slotValues: posters.slotValues,
			status: posters.status,
			renderFileId: posters.renderFileId,
			revisionOf: posters.revisionOf,
			version: posters.version,
			updatedAt: posters.updatedAt,
			sceneWidth: sql<
				number | null
			>`CASE WHEN ${posters.scene} IS NULL THEN NULL ELSE (${posters.scene}->>'width')::int END`,
			sceneHeight: sql<
				number | null
			>`CASE WHEN ${posters.scene} IS NULL THEN NULL ELSE (${posters.scene}->>'height')::int END`
		})
		.from(posters)
		.orderBy(desc(posters.createdAt));
}

export async function listPosterUploads(db: Database, limit = 30) {
	return db
		.select({
			id: posterFiles.id,
			name: posterFiles.name,
			mime: posterFiles.mime,
			sizeBytes: posterFiles.sizeBytes,
			createdAt: posterFiles.createdAt
		})
		.from(posterFiles)
		.where(eq(posterFiles.kind, 'upload'))
		.orderBy(desc(posterFiles.createdAt))
		.limit(limit);
}

export async function getPoster(db: Database, posterId: string) {
	const [row] = await db
		.select({
			id: posters.id,
			title: posters.title,
			templateKey: posters.templateKey,
			slotValues: posters.slotValues,
			scene: posters.scene,
			status: posters.status,
			renderFileId: posters.renderFileId,
			revisionOf: posters.revisionOf,
			errorCode: posters.errorCode,
			version: posters.version,
			approvedAt: posters.approvedAt,
			updatedAt: posters.updatedAt
		})
		.from(posters)
		.where(eq(posters.id, posterId));
	return row ?? null;
}

export async function listPriceableProducts(db: Database) {
	return db
		.select({ id: products.id, name: products.name, sellPriceIdr: products.sellPriceIdr })
		.from(products)
		.where(and(isNull(products.archivedAt), isNotNull(products.sellPriceIdr)))
		.orderBy(asc(products.name));
}

export async function readPosterFile(db: Database, fileId: string) {
	const result = await db.execute<{ mime: string; bytes: Buffer }>(
		sql`SELECT mime, bytes FROM poster_files WHERE id = ${fileId}`
	);
	return result.rows[0] ?? null;
}
