import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { contacts, organizations, products, stockLocations, stockMovements } from '../db/schema.js';
import { ActionError, type ActionContext, type ActionDefinition } from './types.js';

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().min(1).max(max).optional();
const quantity = z.string().regex(/^\d{1,11}(\.\d{1,3})?$/);
const signedQuantity = z
	.string()
	.regex(/^-?\d{1,11}(\.\d{1,3})?$/)
	.refine((value) => Number(value) !== 0);

function invalidFields(error: z.ZodError) {
	return [...new Set(error.issues.map((issue) => String(issue.path[0] ?? '')).filter(Boolean))];
}

function provenance(context: ActionContext) {
	return {
		createdByType: context.actor.type,
		createdById: context.actor.type === 'system' ? null : context.actor.id,
		createdByProposalId: context.proposalId
	};
}

function define<Params>(definition: {
	type: string;
	risk: 'R1' | 'R2';
	schema: z.ZodType<Params>;
	describe: ActionDefinition<Params>['describe'];
	baseTargets?: ActionDefinition<Params>['baseTargets'];
	execute: ActionDefinition<Params>['execute'];
}): ActionDefinition {
	const { schema, ...rest } = definition;
	return {
		...rest,
		parse: (input) => {
			const parsed = schema.safeParse(input);
			return parsed.success
				? { success: true, data: parsed.data }
				: { success: false, fields: invalidFields(parsed.error) };
		}
	} as ActionDefinition;
}

const organizationCreate = define({
	type: 'organization.create',
	risk: 'R1',
	schema: z
		.object({
			name: text(120),
			industry: optionalText(80),
			website: optionalText(200),
			notes: optionalText(1000)
		})
		.strict(),
	describe: (params) => ({
		summary: `Tambah organisasi "${params.name}"`,
		impacts: ['Membuat satu organisasi baru. Bisa diarsipkan lagi.']
	}),
	execute: async (db, params, context) => {
		const [row] = await db
			.insert(organizations)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.returning({
				id: organizations.id,
				name: organizations.name,
				version: organizations.version
			});
		return { entityType: 'organization', entityId: row.id, before: null, after: row };
	}
});

const contactCreate = define({
	type: 'contact.create',
	risk: 'R1',
	schema: z
		.object({
			name: text(120),
			businessName: optionalText(120),
			phoneE164: z
				.string()
				.regex(/^\+[1-9]\d{6,14}$/)
				.optional(),
			email: z.email().max(254).optional(),
			source: optionalText(80),
			notes: optionalText(1000),
			organizationId: z.uuid().optional()
		})
		.strict(),
	describe: (params) => ({
		summary: `Tambah kontak "${params.name}"`,
		impacts: ['Membuat satu kontak baru. Bisa diarsipkan lagi.']
	}),
	baseTargets: (params) =>
		params.organizationId ? [{ table: 'organizations', id: params.organizationId }] : [],
	execute: async (db, params, context) => {
		const [row] = await db
			.insert(contacts)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.returning({ id: contacts.id, name: contacts.name, version: contacts.version });
		return { entityType: 'contact', entityId: row.id, before: null, after: row };
	}
});

const productCreate = define({
	type: 'product.create',
	risk: 'R1',
	schema: z
		.object({
			name: text(120),
			sku: optionalText(60),
			unit: text(20).default('pcs'),
			minStock: quantity.default('0'),
			reorderQty: quantity.default('0')
		})
		.strict(),
	describe: (params) => ({
		summary: `Tambah produk "${params.name}"`,
		impacts: ['Membuat satu produk baru tanpa stok. Bisa diarsipkan lagi.']
	}),
	execute: async (db, params, context) => {
		const [row] = await db
			.insert(products)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.returning({ id: products.id, name: products.name, version: products.version });
		return { entityType: 'product', entityId: row.id, before: null, after: row };
	}
});

const stockLocationCreate = define({
	type: 'stock_location.create',
	risk: 'R1',
	schema: z.object({ name: text(80), parentId: z.uuid().optional() }).strict(),
	describe: (params) => ({
		summary: `Tambah lokasi stok "${params.name}"`,
		impacts: ['Membuat satu lokasi penyimpanan baru. Tidak mengubah angka stok.']
	}),
	execute: async (db, params, context) => {
		if (params.parentId) {
			const [parent] = await db
				.select({ id: stockLocations.id })
				.from(stockLocations)
				.where(
					and(
						eq(stockLocations.workspaceId, context.workspaceId),
						eq(stockLocations.id, params.parentId)
					)
				);
			if (!parent) throw new ActionError('Lokasi induk tidak ditemukan');
		}
		const [row] = await db
			.insert(stockLocations)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.returning({ id: stockLocations.id, name: stockLocations.name });
		return { entityType: 'stock_location', entityId: row.id, before: null, after: row };
	}
});

const stockAdjust = define({
	type: 'stock.adjust',
	risk: 'R2',
	schema: z
		.object({
			productId: z.uuid(),
			qtyDelta: signedQuantity,
			reason: z.enum(['penyesuaian', 'rusak']),
			note: optionalText(300),
			locationId: z.uuid().optional(),
			batch: optionalText(60),
			expiresOn: z.iso.date().optional()
		})
		.strict()
		.refine((value) => value.reason !== 'rusak' || value.qtyDelta.startsWith('-')),
	describe: async (params, db) => {
		const [product] = await db
			.select({ name: products.name, unit: products.unit })
			.from(products)
			.where(eq(products.id, params.productId));
		const label = params.reason === 'rusak' ? 'Catat barang rusak' : 'Sesuaikan stok';
		const sign = params.qtyDelta.startsWith('-') ? '' : '+';
		return {
			summary:
				`${label}: ${product?.name ?? 'produk'}, ${sign}${params.qtyDelta} ${product?.unit ?? ''}`.trim(),
			impacts: [
				'Mengubah angka stok produk ini.',
				'Tercatat sebagai pergerakan baru di buku stok, bukan menimpa angka lama.'
			]
		};
	},
	baseTargets: (params) => [{ table: 'products', id: params.productId }],
	execute: async (db, params, context) => {
		const locked = await db
			.select({ id: products.id, name: products.name, archivedAt: products.archivedAt })
			.from(products)
			.where(and(eq(products.workspaceId, context.workspaceId), eq(products.id, params.productId)))
			.for('update');
		const product = locked[0];
		if (!product || product.archivedAt)
			throw new ActionError('Produk tidak ditemukan atau sudah diarsipkan');

		if (params.locationId) {
			const [location] = await db
				.select({ id: stockLocations.id })
				.from(stockLocations)
				.where(
					and(
						eq(stockLocations.workspaceId, context.workspaceId),
						eq(stockLocations.id, params.locationId)
					)
				);
			if (!location) throw new ActionError('Lokasi stok tidak ditemukan');
		}

		const balance = await db.execute<{ on_hand: string; bucket: string }>(sql`
			SELECT COALESCE(SUM(qty_delta), 0) AS on_hand,
				COALESCE(SUM(qty_delta) FILTER (WHERE location_id IS NOT DISTINCT FROM ${params.locationId ?? null}::uuid
					AND batch IS NOT DISTINCT FROM ${params.batch ?? null}::text
					AND expires_on IS NOT DISTINCT FROM ${params.expiresOn ?? null}::date), 0) AS bucket
			FROM stock_movements
			WHERE workspace_id = ${context.workspaceId} AND product_id = ${params.productId}
		`);
		const before = Number(balance.rows[0].on_hand);
		const delta = Number(params.qtyDelta);
		if (Number(balance.rows[0].bucket) + delta < 0)
			throw new ActionError('Stok di lokasi dan batch ini tidak boleh menjadi negatif');
		const after = before + delta;

		const [movement] = await db
			.insert(stockMovements)
			.values({
				workspaceId: context.workspaceId,
				productId: params.productId,
				qtyDelta: params.qtyDelta,
				reason: params.reason,
				sourceKey: `proposal:${context.proposalId}`,
				note: params.note ?? null,
				locationId: params.locationId ?? null,
				batch: params.batch ?? null,
				expiresOn: params.expiresOn ?? null,
				...provenance(context)
			})
			.returning({ id: stockMovements.id });
		await db
			.update(products)
			.set({ version: sql`${products.version} + 1`, updatedAt: sql`now()` })
			.where(and(eq(products.workspaceId, context.workspaceId), eq(products.id, params.productId)));
		return {
			entityType: 'product',
			entityId: params.productId,
			before: { quantityOnHand: before },
			after: { quantityOnHand: after, movementId: movement.id }
		};
	}
});

export const forbiddenActions = new Set([
	'payment.transfer',
	'payment.refund',
	'payout.release',
	'erp.restructure',
	'data.purge'
]);

const registry = new Map<string, ActionDefinition>(
	[organizationCreate, contactCreate, productCreate, stockLocationCreate, stockAdjust].map(
		(definition) => [definition.type, definition]
	)
);

export function findAction(type: string) {
	return registry.get(type);
}

export function registeredActionTypes() {
	return [...registry.keys()];
}
