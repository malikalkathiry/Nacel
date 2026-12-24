import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../../db/context.js';
import {
	marketplaceEvents,
	marketplaceItems,
	marketplaceShops,
	marketplaceSyncJobs,
	marketplaceTrackingEvents,
	products,
	salesOrders
} from '../../db/schema.js';
import { marketplaceProviders, providerLabels } from '../../marketplace/types.js';
import { ActionError, type ActionDefinition } from '../types.js';
import { define, provenance, text } from './shared.js';

async function loadShop(db: Database, workspaceId: string | null, shopId: string) {
	const [shop] = await db
		.select()
		.from(marketplaceShops)
		.where(
			workspaceId
				? and(eq(marketplaceShops.workspaceId, workspaceId), eq(marketplaceShops.id, shopId))
				: eq(marketplaceShops.id, shopId)
		);
	return shop ?? null;
}

const realShopRisk = async (shopId: string, db: Database) =>
	(await loadShop(db, null, shopId))?.mode === 'simulasi' ? ('R1' as const) : ('R2' as const);

const shopMap = define({
	type: 'marketplace_shop.map',
	risk: 'R1',
	schema: z
		.object({
			provider: z.enum(marketplaceProviders),
			externalShopId: text(80),
			name: text(120)
		})
		.strict(),
	describe: (params) => ({
		summary: `Petakan toko ${providerLabels[params.provider]} "${params.name}" (ID ${params.externalShopId})`,
		impacts: [
			'Toko dicatat dalam mode simulasi: belum tersambung ke marketplace dan tidak ada panggilan keluar nyata.',
			'Pesanan baru hanya masuk bila marketplace mengirim kejadian bertanda tangan sah dan kredensial partner sudah dipasang di server.'
		]
	}),
	execute: async (db, params, context) => {
		const prov = provenance(context);
		try {
			const [shop] = await db
				.insert(marketplaceShops)
				.values({
					workspaceId: context.workspaceId,
					provider: params.provider,
					externalShopId: params.externalShopId,
					name: params.name,
					...prov
				})
				.returning({ id: marketplaceShops.id });
			return {
				entityType: 'marketplace_shop',
				entityId: shop.id,
				before: null,
				after: { provider: params.provider, name: params.name, mode: 'simulasi' }
			};
		} catch (error) {
			const code = ((error as { cause?: unknown })?.cause as { code?: string } | undefined)?.code;
			if (code === '23505') throw new ActionError('ID toko ini sudah dipetakan');
			throw error;
		}
	}
});

const itemMap = define({
	type: 'marketplace_item.map',
	risk: 'R1',
	resolveRisk: (params, db) => realShopRisk(params.shopId, db),
	schema: z
		.object({
			shopId: z.uuid(),
			productId: z.uuid(),
			externalItemId: text(80),
			externalModelId: text(80).default('0')
		})
		.strict(),
	baseTargets: (params) => [
		{ table: 'marketplace_shops', id: params.shopId },
		{ table: 'products', id: params.productId }
	],
	describe: async (params, db) => {
		const shop = await loadShop(db, null, params.shopId);
		const [product] = await db
			.select({ name: products.name })
			.from(products)
			.where(eq(products.id, params.productId));
		return {
			summary: `Petakan item ${params.externalItemId}/${params.externalModelId} di ${shop?.name ?? 'toko'} ke produk ${product?.name ?? 'produk'}`,
			impacts: [
				'Stok dan harga produk ini bisa dikirim ke item marketplace tersebut lewat antrean sinkron.',
				'Pesanan yang tertahan karena SKU tidak dikenal akan diproses ulang.'
			]
		};
	},
	execute: async (db, params, context) => {
		const shop = await loadShop(db, context.workspaceId, params.shopId);
		if (!shop) throw new ActionError('Toko tidak ditemukan');
		const [product] = await db
			.select({ id: products.id })
			.from(products)
			.where(and(eq(products.workspaceId, context.workspaceId), eq(products.id, params.productId)));
		if (!product) throw new ActionError('Produk tidak ditemukan');
		const inserted = await db
			.insert(marketplaceItems)
			.values({
				workspaceId: context.workspaceId,
				shopId: params.shopId,
				productId: params.productId,
				externalItemId: params.externalItemId,
				externalModelId: params.externalModelId,
				source: 'manual'
			})
			.onConflictDoNothing()
			.returning({ id: marketplaceItems.id });
		if (!inserted[0]) throw new ActionError('Item marketplace ini sudah dipetakan');
		const released = await db
			.update(marketplaceEvents)
			.set({ status: 'menunggu', attempts: 0, nextAttemptAt: sql`now()`, lastError: null })
			.where(
				and(
					eq(marketplaceEvents.workspaceId, context.workspaceId),
					eq(marketplaceEvents.shopId, params.shopId),
					eq(marketplaceEvents.status, 'butuh_pemetaan')
				)
			)
			.returning({ id: marketplaceEvents.id });
		return {
			entityType: 'marketplace_item',
			entityId: inserted[0].id,
			before: null,
			after: { productId: params.productId, eventsReleased: released.length }
		};
	}
});

const shopSetSync = define({
	type: 'marketplace_shop.set_sync',
	risk: 'R1',
	resolveRisk: (params, db) =>
		params.syncStock || params.syncPrice ? realShopRisk(params.shopId, db) : Promise.resolve('R1'),
	schema: z.object({ shopId: z.uuid(), syncStock: z.boolean(), syncPrice: z.boolean() }).strict(),
	baseTargets: (params) => [{ table: 'marketplace_shops', id: params.shopId }],
	describe: async (params, db) => {
		const shop = await loadShop(db, null, params.shopId);
		return {
			summary: `Sinkron otomatis ${shop?.name ?? 'toko'}: stok ${params.syncStock ? 'aktif' : 'mati'}, harga ${params.syncPrice ? 'aktif' : 'mati'}`,
			impacts:
				shop?.mode === 'simulasi'
					? ['Toko masih simulasi: pekerjaan sinkron hanya dicatat, tidak dikirim ke marketplace.']
					: ['Setiap perubahan stok akan dikirim ke marketplace secara otomatis.']
		};
	},
	execute: async (db, params, context) => {
		const shop = await loadShop(db, context.workspaceId, params.shopId);
		if (!shop) throw new ActionError('Toko tidak ditemukan');
		await db
			.update(marketplaceShops)
			.set({
				syncStock: params.syncStock,
				syncPrice: params.syncPrice,
				version: sql`${marketplaceShops.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(marketplaceShops.workspaceId, context.workspaceId),
					eq(marketplaceShops.id, params.shopId)
				)
			);
		return {
			entityType: 'marketplace_shop',
			entityId: params.shopId,
			before: { syncStock: shop.syncStock, syncPrice: shop.syncPrice },
			after: { syncStock: params.syncStock, syncPrice: params.syncPrice }
		};
	}
});

const syncTrigger = define({
	type: 'marketplace_sync.trigger',
	risk: 'R1',
	resolveRisk: (params, db) => realShopRisk(params.shopId, db),
	schema: z
		.object({
			shopId: z.uuid(),
			kind: z.enum(['stok', 'harga']),
			productId: z.uuid().optional()
		})
		.strict(),
	baseTargets: (params) => [{ table: 'marketplace_shops', id: params.shopId }],
	describe: async (params, db) => {
		const shop = await loadShop(db, null, params.shopId);
		return {
			summary: `Sinkron ${params.kind} ke ${shop?.name ?? 'toko'}${params.productId ? ' untuk satu produk' : ' untuk semua produk terpetakan'}`,
			impacts:
				shop?.mode === 'simulasi'
					? [
							'Toko masih simulasi: hanya dicatat sebagai disimulasikan, tidak dikirim ke marketplace.'
						]
					: [`Mengirim ${params.kind} ke marketplace sungguhan.`]
		};
	},
	execute: async (db, params, context) => {
		const shop = await loadShop(db, context.workspaceId, params.shopId);
		if (!shop) throw new ActionError('Toko tidak ditemukan');
		const mapped = await db
			.selectDistinct({ productId: marketplaceItems.productId })
			.from(marketplaceItems)
			.where(
				and(
					eq(marketplaceItems.workspaceId, context.workspaceId),
					eq(marketplaceItems.shopId, params.shopId),
					params.productId ? eq(marketplaceItems.productId, params.productId) : undefined
				)
			)
			.limit(200);
		if (mapped.length === 0) throw new ActionError('Belum ada produk yang dipetakan ke toko ini');
		const queued = await db
			.insert(marketplaceSyncJobs)
			.values(
				mapped.map((row) => ({
					workspaceId: context.workspaceId,
					shopId: params.shopId,
					productId: row.productId,
					kind: params.kind
				}))
			)
			.onConflictDoNothing()
			.returning({ id: marketplaceSyncJobs.id });
		return {
			entityType: 'marketplace_shop',
			entityId: params.shopId,
			before: null,
			after: { kind: params.kind, queued: queued.length }
		};
	}
});

const orderSync = define({
	type: 'marketplace_order.sync',
	risk: 'R1',
	userOnly: true,
	allowSystem: true,
	schema: z
		.object({
			orderId: z.uuid(),
			shopId: z.uuid(),
			eventId: z.uuid(),
			rawStatus: text(60),
			courier: text(120).nullable(),
			trackingNumber: text(120).nullable(),
			shipped: z.boolean(),
			items: z
				.array(
					z
						.object({
							productId: z.uuid(),
							externalItemId: text(80),
							externalModelId: text(80)
						})
						.strict()
				)
				.max(50)
		})
		.strict(),
	baseTargets: (params) => [{ table: 'sales_orders', id: params.orderId }],
	describe: (params) => ({
		summary: `Catat status marketplace ${params.rawStatus}${params.trackingNumber ? ` dan resi ${params.trackingNumber}` : ''}`,
		impacts: ['Hanya mencatat keterangan kiriman pada pesanan; stok dan status ERP tidak berubah.']
	}),
	execute: async (db, params, context) => {
		const [order] = await db
			.select()
			.from(salesOrders)
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			)
			.for('update');
		if (!order) throw new ActionError('Pesanan tidak ditemukan');
		const shop = await loadShop(db, context.workspaceId, params.shopId);
		if (!shop) throw new ActionError('Toko tidak ditemukan');
		await db
			.update(salesOrders)
			.set({
				marketplaceShopId: params.shopId,
				marketplaceStatus: params.rawStatus,
				courier: params.courier ?? order.courier,
				trackingNumber: params.trackingNumber ?? order.trackingNumber,
				shippedAt: order.shippedAt ?? (params.shipped ? sql`now()` : null),
				version: sql`${salesOrders.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			);
		if (params.items.length > 0) {
			await db
				.insert(marketplaceItems)
				.values(
					params.items.map((item) => ({
						workspaceId: context.workspaceId,
						shopId: params.shopId,
						productId: item.productId,
						externalItemId: item.externalItemId,
						externalModelId: item.externalModelId,
						source: 'pesanan'
					}))
				)
				.onConflictDoNothing();
		}
		if (params.trackingNumber) {
			await db
				.insert(marketplaceTrackingEvents)
				.values({
					workspaceId: context.workspaceId,
					orderId: params.orderId,
					shopId: params.shopId,
					dedupKey: `mp:${params.eventId}`,
					trackingNumber: params.trackingNumber,
					courier: params.courier,
					status: params.rawStatus
				})
				.onConflictDoNothing();
		}
		return {
			entityType: 'sales_order',
			entityId: params.orderId,
			before: { marketplaceStatus: order.marketplaceStatus, trackingNumber: order.trackingNumber },
			after: {
				marketplaceStatus: params.rawStatus,
				trackingNumber: params.trackingNumber ?? order.trackingNumber,
				courier: params.courier ?? order.courier
			}
		};
	}
});

export const marketplaceActions: ActionDefinition[] = [
	shopMap,
	itemMap,
	shopSetSync,
	syncTrigger,
	orderSync
];
