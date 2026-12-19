import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import {
	contacts,
	organizations,
	products,
	stockBatches,
	stockLevels,
	stockLocations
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
			quantityOnHand: sql<string>`coalesce(${stockLevels.quantityOnHand}, 0)::text`
		})
		.from(products)
		.leftJoin(
			stockLevels,
			and(eq(stockLevels.workspaceId, products.workspaceId), eq(stockLevels.productId, products.id))
		)
		.where(isNull(products.archivedAt))
		.orderBy(asc(products.name));
}

export async function listOrganizations(db: Database) {
	return db
		.select({
			id: organizations.id,
			name: organizations.name,
			industry: organizations.industry,
			website: organizations.website
		})
		.from(organizations)
		.where(isNull(organizations.archivedAt))
		.orderBy(asc(organizations.name));
}

export async function listContacts(db: Database) {
	return db
		.select({
			id: contacts.id,
			name: contacts.name,
			businessName: contacts.businessName,
			phoneE164: contacts.phoneE164,
			email: contacts.email,
			organizationName: organizations.name
		})
		.from(contacts)
		.leftJoin(
			organizations,
			and(
				eq(organizations.workspaceId, contacts.workspaceId),
				eq(organizations.id, contacts.organizationId)
			)
		)
		.where(isNull(contacts.archivedAt))
		.orderBy(asc(contacts.name));
}

export async function listLocations(db: Database) {
	return db
		.select({ id: stockLocations.id, name: stockLocations.name, parentId: stockLocations.parentId })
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
			expired: sql<boolean>`${stockBatches.expiresOn} < current_date`,
			quantityOnHand: sql<string>`${stockBatches.quantityOnHand}::text`
		})
		.from(stockBatches)
		.orderBy(asc(stockBatches.expiresOn));
}
