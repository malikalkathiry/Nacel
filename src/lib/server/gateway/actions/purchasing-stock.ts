import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import { MAX_IMPORT_ROWS } from '../../../catalog/import.js';
import { setPrimaryChannels, splitChannels } from '../../channels.js';
import type { Database } from '../../db/context.js';
import {
	products,
	purchaseOrderLines,
	purchaseOrders,
	stockLocations,
	stockMovements,
	supplierPrices,
	suppliers
} from '../../db/schema.js';
import { ActionError, type ActionDefinition } from '../types.js';
import {
	bucketBalance,
	define,
	extraChannelFields,
	fromMillis,
	optionalText,
	orderTotal,
	phoneE164,
	priceIdr,
	provenance,
	quantity,
	requireLocation,
	rupiah,
	signedQuantity,
	text,
	toMillis
} from './shared.js';

const supplierCreate = define({
	type: 'supplier.create',
	risk: 'R1',
	schema: z
		.object({
			name: text(120),
			phoneE164: phoneE164.optional(),
			email: z.email().max(254).optional(),
			address: optionalText(500),
			leadTimeDays: z.number().int().min(0).max(365).optional(),
			notes: optionalText(1000),
			...extraChannelFields
		})
		.strict(),
	describe: (params) => ({
		summary: `Tambah pemasok "${params.name}"`,
		impacts: ['Membuat satu pemasok baru. Tidak ada pesanan yang dibuat.']
	}),
	execute: async (db, params, context) => {
		const { fields, channels } = splitChannels(params);
		const [row] = await db
			.insert(suppliers)
			.values({ workspaceId: context.workspaceId, ...fields, ...provenance(context) })
			.returning({ id: suppliers.id, name: suppliers.name, version: suppliers.version });
		await setPrimaryChannels(
			db,
			context,
			{ supplierId: row.id },
			{
				whatsapp: fields.phoneE164,
				email: fields.email,
				...channels
			}
		);
		return { entityType: 'supplier', entityId: row.id, before: null, after: row };
	}
});

const supplierPriceSet = define({
	type: 'supplier_price.set',
	risk: 'R1',
	schema: z
		.object({
			supplierId: z.uuid(),
			productId: z.uuid(),
			unitPriceIdr: priceIdr,
			minQty: quantity.refine((value) => Number(value) > 0).default('1')
		})
		.strict(),
	describe: async (params, db) => {
		const [row] = await db
			.select({ supplier: suppliers.name, product: products.name })
			.from(suppliers)
			.innerJoin(products, eq(products.id, params.productId))
			.where(eq(suppliers.id, params.supplierId));
		return {
			summary: `Atur harga ${row?.product ?? 'produk'} dari ${row?.supplier ?? 'pemasok'}: ${rupiah(params.unitPriceIdr)}`,
			impacts: ['Menyimpan atau mengganti harga acuan. PO yang sudah ada tidak berubah.']
		};
	},
	execute: async (db, params, context) => {
		const [supplier] = await db
			.select({ id: suppliers.id })
			.from(suppliers)
			.where(
				and(
					eq(suppliers.workspaceId, context.workspaceId),
					eq(suppliers.id, params.supplierId),
					sql`${suppliers.archivedAt} IS NULL`
				)
			);
		const [product] = await db
			.select({ id: products.id })
			.from(products)
			.where(
				and(
					eq(products.workspaceId, context.workspaceId),
					eq(products.id, params.productId),
					sql`${products.archivedAt} IS NULL`
				)
			);
		if (!supplier || !product) throw new ActionError('Pemasok atau produk tidak ditemukan');
		const [row] = await db
			.insert(supplierPrices)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.onConflictDoUpdate({
				target: [supplierPrices.workspaceId, supplierPrices.supplierId, supplierPrices.productId],
				set: {
					unitPriceIdr: params.unitPriceIdr,
					minQty: params.minQty,
					updatedAt: sql`now()`
				}
			})
			.returning({ id: supplierPrices.id, unitPriceIdr: supplierPrices.unitPriceIdr });
		return { entityType: 'supplier_price', entityId: row.id, before: null, after: row };
	}
});

const purchaseLine = z
	.object({
		productId: z.uuid(),
		qty: quantity.refine((value) => Number(value) > 0),
		unitPriceIdr: priceIdr
	})
	.strict();

const poCreateDraft = define({
	type: 'po.create_draft',
	risk: 'R1',
	schema: z
		.object({
			supplierId: z.uuid(),
			lines: z
				.array(purchaseLine)
				.min(1)
				.max(50)
				.refine((lines) => new Set(lines.map((line) => line.productId)).size === lines.length),
			expectedOn: z.iso.date().optional(),
			note: optionalText(500)
		})
		.strict(),
	describe: async (params, db) => {
		const [supplier] = await db
			.select({ name: suppliers.name })
			.from(suppliers)
			.where(eq(suppliers.id, params.supplierId));
		const total = await orderTotal(db, params.lines);
		return {
			summary: `Buat draf PO ke ${supplier?.name ?? 'pemasok'}: ${params.lines.length} barang, ${rupiah(total)}`,
			impacts: [
				'Membuat satu PO berstatus Draf. Stok tidak berubah dan tidak ada pesan terkirim.',
				'Draf bisa dipesan atau dibatalkan nanti.'
			]
		};
	},
	execute: async (db, params, context) => {
		const [supplier] = await db
			.select({ id: suppliers.id, archivedAt: suppliers.archivedAt })
			.from(suppliers)
			.where(
				and(eq(suppliers.workspaceId, context.workspaceId), eq(suppliers.id, params.supplierId))
			);
		if (!supplier || supplier.archivedAt)
			throw new ActionError('Pemasok tidak ditemukan atau sudah diarsipkan');
		const found = await db
			.select({ id: products.id })
			.from(products)
			.where(
				and(
					eq(products.workspaceId, context.workspaceId),
					inArray(
						products.id,
						params.lines.map((line) => line.productId)
					),
					sql`${products.archivedAt} IS NULL`
				)
			);
		if (found.length !== params.lines.length)
			throw new ActionError('Ada produk yang tidak ditemukan atau sudah diarsipkan');

		await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`po:${context.workspaceId}`}))`);
		const next = await db.execute<{ seq: number }>(sql`
			SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM purchase_orders WHERE workspace_id = ${context.workspaceId}
		`);
		const seq = Number(next.rows[0].seq);
		const total = await orderTotal(db, params.lines);
		const [order] = await db
			.insert(purchaseOrders)
			.values({
				workspaceId: context.workspaceId,
				seq,
				number: `PO-${String(seq).padStart(4, '0')}`,
				supplierId: params.supplierId,
				totalIdr: total,
				expectedOn: params.expectedOn ?? null,
				note: params.note ?? null,
				...provenance(context)
			})
			.returning({ id: purchaseOrders.id, number: purchaseOrders.number });
		await db.insert(purchaseOrderLines).values(
			params.lines.map((line) => ({
				workspaceId: context.workspaceId,
				poId: order.id,
				productId: line.productId,
				qty: line.qty,
				unitPriceIdr: line.unitPriceIdr
			}))
		);
		return {
			entityType: 'purchase_order',
			entityId: order.id,
			before: null,
			after: { number: order.number, totalIdr: total, lines: params.lines.length, status: 'draf' }
		};
	}
});

async function lockOrder(db: Database, workspaceId: string, poId: string, status: string) {
	const [order] = await db
		.select({
			id: purchaseOrders.id,
			number: purchaseOrders.number,
			status: purchaseOrders.status,
			totalIdr: purchaseOrders.totalIdr
		})
		.from(purchaseOrders)
		.where(and(eq(purchaseOrders.workspaceId, workspaceId), eq(purchaseOrders.id, poId)))
		.for('update');
	if (!order) throw new ActionError('PO tidak ditemukan');
	if (order.status !== status) throw new ActionError(`PO harus berstatus ${status}`);
	return order;
}

const poPlace = define({
	type: 'po.place',
	risk: 'R2',
	schema: z.object({ poId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [order] = await db
			.select({ number: purchaseOrders.number, total: purchaseOrders.totalIdr })
			.from(purchaseOrders)
			.where(eq(purchaseOrders.id, params.poId));
		return {
			summary: `Pesan ${order?.number ?? 'PO'}: ${rupiah(order?.total ?? 0)}`,
			impacts: [
				'Mengubah status PO dari Draf menjadi Dipesan.',
				'Stok belum berubah sampai barang diterima.',
				'Tidak ada pesan terkirim ke pemasok. Teks siap salin tersedia di halaman PO.'
			]
		};
	},
	baseTargets: (params) => [{ table: 'purchase_orders', id: params.poId }],
	execute: async (db, params, context) => {
		const order = await lockOrder(db, context.workspaceId, params.poId, 'draf');
		await db
			.update(purchaseOrders)
			.set({
				status: 'dipesan',
				version: sql`${purchaseOrders.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(purchaseOrders.workspaceId, context.workspaceId), eq(purchaseOrders.id, params.poId))
			);
		return {
			entityType: 'purchase_order',
			entityId: params.poId,
			before: { status: 'draf' },
			after: { status: 'dipesan', number: order.number }
		};
	}
});

const poReceive = define({
	type: 'po.receive',
	risk: 'R2',
	schema: z
		.object({
			poId: z.uuid(),
			lines: z
				.array(
					z
						.object({
							lineId: z.uuid(),
							qty: quantity.refine((value) => Number(value) > 0),
							damagedQty: quantity.optional(),
							locationId: z.uuid().optional(),
							batch: optionalText(60),
							expiresOn: z.iso.date().optional()
						})
						.strict()
						.refine((line) => !line.damagedQty || toMillis(line.damagedQty) <= toMillis(line.qty), {
							path: ['damagedQty']
						})
				)
				.min(1)
				.max(50)
				.refine((lines) => new Set(lines.map((line) => line.lineId)).size === lines.length)
		})
		.strict(),
	describe: async (params, db) => {
		const [order] = await db
			.select({ number: purchaseOrders.number })
			.from(purchaseOrders)
			.where(eq(purchaseOrders.id, params.poId));
		const lineIds = params.lines.map((l) => l.lineId);
		const lineRows = await db
			.select({
				lineId: purchaseOrderLines.id,
				productName: products.name,
				sku: products.sku,
				unit: products.unit,
				onHand: sql<string>`COALESCE((SELECT sum(sm.qty_delta) FROM stock_movements sm WHERE sm.product_id = ${products.id}), 0)`
			})
			.from(purchaseOrderLines)
			.innerJoin(products, eq(products.id, purchaseOrderLines.productId))
			.where(inArray(purchaseOrderLines.id, lineIds));
		const byLine = new Map(lineRows.map((r) => [r.lineId, r]));
		const itemImpacts = params.lines.slice(0, 5).map((line) => {
			const info = byLine.get(line.lineId);
			if (!info) return `Baris ${line.lineId}: +${line.qty}`;
			const before = Number(info.onHand);
			const damaged = Number(line.damagedQty ?? 0);
			const after = before + Number(line.qty) - damaged;
			return `${info.productName}${info.sku ? ` (${info.sku})` : ''}: +${line.qty} ${info.unit}${damaged > 0 ? `, ${damaged} rusak langsung dicatat` : ''} (Stok ${before} → ${after})`;
		});
		if (params.lines.length > 5) itemImpacts.push(`+${params.lines.length - 5} baris lainnya`);
		return {
			summary: `Terima barang ${order?.number ?? 'PO'}: ${params.lines.length} baris`,
			impacts: [
				...itemImpacts,
				'Menambah stok sesuai jumlah yang diterima, tercatat di buku stok.',
				'PO selesai otomatis bila semua baris sudah diterima penuh.'
			]
		};
	},
	baseTargets: (params) => [{ table: 'purchase_orders', id: params.poId }],
	execute: async (db, params, context) => {
		const order = await lockOrder(db, context.workspaceId, params.poId, 'dipesan');
		const lines = await db
			.select()
			.from(purchaseOrderLines)
			.where(
				and(
					eq(purchaseOrderLines.workspaceId, context.workspaceId),
					eq(purchaseOrderLines.poId, params.poId)
				)
			)
			.for('update');
		const byId = new Map(lines.map((line) => [line.id, line]));
		const received = new Map<string, number>();

		for (const entry of params.lines) {
			const line = byId.get(entry.lineId);
			if (!line) throw new ActionError('Baris PO tidak ditemukan');
			const remaining = Number(line.qty) - Number(line.receivedQty);
			if (Number(entry.qty) > remaining + 1e-9)
				throw new ActionError('Jumlah diterima melebihi sisa pesanan');
			await requireLocation(db, context.workspaceId, entry.locationId);
			const bucket = {
				workspaceId: context.workspaceId,
				productId: line.productId,
				poLineId: line.id,
				locationId: entry.locationId ?? null,
				batch: entry.batch ?? null,
				expiresOn: entry.expiresOn ?? null,
				...provenance(context)
			};
			await db.insert(stockMovements).values([
				{
					...bucket,
					qtyDelta: entry.qty,
					reason: 'penerimaan',
					sourceKey: `proposal:${context.proposalId}:${line.id}`
				},
				...(entry.damagedQty && toMillis(entry.damagedQty) > 0
					? [
							{
								...bucket,
								qtyDelta: `-${entry.damagedQty}`,
								reason: 'rusak',
								sourceKey: `proposal:${context.proposalId}:${line.id}:rusak`,
								note: 'Rusak saat penerimaan'
							}
						]
					: [])
			]);
			await db
				.update(purchaseOrderLines)
				.set({ receivedQty: sql`${purchaseOrderLines.receivedQty} + ${entry.qty}::numeric` })
				.where(
					and(
						eq(purchaseOrderLines.workspaceId, context.workspaceId),
						eq(purchaseOrderLines.id, line.id)
					)
				);
			received.set(line.id, Number(entry.qty));
		}

		const complete = lines.every(
			(line) => Number(line.receivedQty) + (received.get(line.id) ?? 0) >= Number(line.qty) - 1e-9
		);
		const status = complete ? 'selesai' : 'dipesan';
		await db
			.update(purchaseOrders)
			.set({ status, version: sql`${purchaseOrders.version} + 1`, updatedAt: sql`now()` })
			.where(
				and(eq(purchaseOrders.workspaceId, context.workspaceId), eq(purchaseOrders.id, params.poId))
			);
		return {
			entityType: 'purchase_order',
			entityId: params.poId,
			before: { status: 'dipesan' },
			after: { status, number: order.number, linesReceived: params.lines.length }
		};
	}
});

const stockLocationCreate = define({
	type: 'stock_location.create',
	risk: 'R1',
	schema: z
		.object({ name: text(80), parentId: z.uuid().optional(), sellable: z.boolean().default(true) })
		.strict(),
	describe: (params) => ({
		summary: `Tambah lokasi stok "${params.name}"`,
		impacts: [
			'Membuat satu lokasi penyimpanan baru. Tidak mengubah angka stok.',
			...(params.sellable
				? []
				: [
						'Lokasi tidak untuk dijual (karantina atau transit): stok di sini tidak dihitung Tersedia dan tidak bisa dikirim.'
					])
		]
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
		.refine((value) => value.reason !== 'rusak' || value.qtyDelta.startsWith('-'))
		.refine((value) => value.reason !== 'rusak' || Boolean(value.note), { path: ['note'] }),
	describe: async (params, db) => {
		const [product] = await db
			.select({
				name: products.name,
				sku: products.sku,
				unit: products.unit,
				archivedAt: products.archivedAt,
				onHand: sql<string>`COALESCE((SELECT sum(sm.qty_delta) FROM stock_movements sm WHERE sm.product_id = products.id), 0)`
			})
			.from(products)
			.where(eq(products.id, params.productId));
		const label = params.reason === 'rusak' ? 'Catat barang rusak' : 'Sesuaikan stok';
		const sign = params.qtyDelta.startsWith('-') ? '' : '+';
		const stockLine = product
			? `${product.name}${product.sku ? ` (${product.sku})` : ''}: ${sign}${params.qtyDelta} ${product.unit} (Stok ${Number(product.onHand)} → ${Number(product.onHand) + Number(params.qtyDelta)})`
			: null;
		return {
			summary:
				`${label}: ${product?.name ?? 'produk'}, ${sign}${params.qtyDelta} ${product?.unit ?? ''}`.trim(),
			impacts: [
				...(stockLine ? [stockLine] : []),
				...(product?.archivedAt
					? ['Produk ini sudah diarsipkan, jadi usulan akan gagal bila disetujui.']
					: []),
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

		await requireLocation(db, context.workspaceId, params.locationId);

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

const stockBucketKey = (line: {
	productId: string;
	locationId?: string | null;
	batch?: string;
	expiresOn?: string;
}) => [line.productId, line.locationId ?? '', line.batch ?? '', line.expiresOn ?? ''].join('|');

const stockCountLine = z
	.object({
		productId: z.uuid(),
		locationId: z.uuid().optional(),
		batch: optionalText(60),
		expiresOn: z.iso.date().optional(),
		systemQty: z.string().regex(/^-?\d{1,11}(\.\d{1,3})?$/),
		countedQty: quantity,
		note: optionalText(300)
	})
	.strict();

const stockCount = define({
	type: 'stock.count',
	risk: 'R2',
	schema: z
		.object({
			lines: z
				.array(stockCountLine)
				.min(1)
				.max(50)
				.refine((lines) => new Set(lines.map(stockBucketKey)).size === lines.length)
		})
		.strict(),
	describe: async (params, db) => {
		const rows = await db
			.select({ id: products.id, name: products.name, unit: products.unit })
			.from(products)
			.where(
				inArray(
					products.id,
					params.lines.map((line) => line.productId)
				)
			);
		const byId = new Map(rows.map((row) => [row.id, row]));
		const impacts = params.lines.slice(0, 5).map((line) => {
			const product = byId.get(line.productId);
			const difference = fromMillis(toMillis(line.countedQty) - toMillis(line.systemQty));
			return `${product?.name ?? line.productId}${line.batch ? ` (batch ${line.batch})` : ''}: Sistem ${Number(line.systemQty)}, hitung ${Number(line.countedQty)}, selisih ${difference} ${product?.unit ?? ''}`.trim();
		});
		if (params.lines.length > 5) impacts.push(`+${params.lines.length - 5} baris lainnya`);
		return {
			summary: `Opname stok: ${params.lines.length} baris`,
			impacts: [
				...impacts,
				'Selisih dicatat sebagai pergerakan baru berjenis Opname, bukan menimpa angka lama.',
				'Ditolak bila stok bergerak sejak dihitung, supaya penerimaan di antaranya tidak tertimpa.'
			]
		};
	},
	baseTargets: (params) =>
		[...new Set(params.lines.map((line) => line.productId))]
			.sort()
			.map((id) => ({ table: 'products' as const, id })),
	execute: async (db, params, context) => {
		const productIds = [...new Set(params.lines.map((line) => line.productId))].sort();
		const locked = await db
			.select({ id: products.id, archivedAt: products.archivedAt })
			.from(products)
			.where(and(eq(products.workspaceId, context.workspaceId), inArray(products.id, productIds)))
			.orderBy(products.id)
			.for('update');
		if (locked.length !== productIds.length || locked.some((product) => product.archivedAt))
			throw new ActionError('Ada produk yang tidak ditemukan atau sudah diarsipkan');

		const movements: (typeof stockMovements.$inferInsert)[] = [];
		for (const [index, line] of params.lines.entries()) {
			await requireLocation(db, context.workspaceId, line.locationId);
			const balance = await bucketBalance(db, context.workspaceId, line);
			if (balance !== toMillis(line.systemQty))
				throw new ActionError('Stok bergerak sejak dihitung, hitung ulang');
			const difference = toMillis(line.countedQty) - balance;
			if (difference === 0)
				throw new ActionError(
					'Hasil hitung sama dengan stok sistem, tidak ada selisih untuk dicatat'
				);
			movements.push({
				workspaceId: context.workspaceId,
				productId: line.productId,
				qtyDelta: fromMillis(difference),
				reason: 'opname',
				sourceKey: `proposal:${context.proposalId}:${index}`,
				note: line.note ?? null,
				locationId: line.locationId ?? null,
				batch: line.batch ?? null,
				expiresOn: line.expiresOn ?? null,
				...provenance(context)
			});
		}
		await db.insert(stockMovements).values(movements);
		await db
			.update(products)
			.set({ version: sql`${products.version} + 1`, updatedAt: sql`now()` })
			.where(and(eq(products.workspaceId, context.workspaceId), inArray(products.id, productIds)));
		return {
			entityType: 'product',
			entityId: productIds[0],
			before: null,
			after: {
				lines: movements.length,
				differences: movements.map((movement) => ({
					productId: movement.productId,
					qtyDelta: movement.qtyDelta
				}))
			}
		};
	}
});

const stockTransfer = define({
	type: 'stock.transfer',
	risk: 'R2',
	schema: z
		.object({
			productId: z.uuid(),
			fromLocationId: z.uuid().nullable().optional(),
			toLocationId: z.uuid().nullable().optional(),
			qty: quantity.refine((value) => Number(value) > 0),
			batch: optionalText(60),
			expiresOn: z.iso.date().optional(),
			note: optionalText(300)
		})
		.strict()
		.refine((value) => (value.fromLocationId ?? null) !== (value.toLocationId ?? null), {
			path: ['toLocationId']
		}),
	describe: async (params, db) => {
		const [product] = await db
			.select({ name: products.name, unit: products.unit })
			.from(products)
			.where(eq(products.id, params.productId));
		const ids = [params.fromLocationId, params.toLocationId].filter((id): id is string =>
			Boolean(id)
		);
		const locations =
			ids.length === 0
				? []
				: await db
						.select({
							id: stockLocations.id,
							name: stockLocations.name,
							sellable: stockLocations.sellable
						})
						.from(stockLocations)
						.where(inArray(stockLocations.id, ids));
		const label = (id?: string | null) =>
			id ? (locations.find((location) => location.id === id)?.name ?? 'lokasi') : 'Tanpa lokasi';
		const destination = locations.find((location) => location.id === params.toLocationId);
		const source = locations.find((location) => location.id === params.fromLocationId);
		return {
			summary:
				`Pindahkan ${params.qty} ${product?.unit ?? ''} ${product?.name ?? 'produk'} dari ${label(params.fromLocationId)} ke ${label(params.toLocationId)}`.replace(
					/\s+/g,
					' '
				),
			impacts: [
				'Dicatat sebagai dua pergerakan (keluar dan masuk) dalam satu langkah. Total stok tidak berubah.',
				...(destination && !destination.sellable
					? ['Lokasi tujuan tidak untuk dijual, jadi jumlah ini tidak lagi dihitung Tersedia.']
					: []),
				...(source && !source.sellable && (!destination || destination.sellable)
					? ['Jumlah ini kembali dihitung Tersedia.']
					: [])
			]
		};
	},
	baseTargets: (params) => [{ table: 'products', id: params.productId }],
	execute: async (db, params, context) => {
		const [product] = await db
			.select({ id: products.id, archivedAt: products.archivedAt })
			.from(products)
			.where(and(eq(products.workspaceId, context.workspaceId), eq(products.id, params.productId)))
			.for('update');
		if (!product || product.archivedAt)
			throw new ActionError('Produk tidak ditemukan atau sudah diarsipkan');
		await requireLocation(db, context.workspaceId, params.fromLocationId);
		await requireLocation(db, context.workspaceId, params.toLocationId);
		const balance = await bucketBalance(db, context.workspaceId, {
			productId: params.productId,
			locationId: params.fromLocationId,
			batch: params.batch,
			expiresOn: params.expiresOn
		});
		if (balance < toMillis(params.qty))
			throw new ActionError('Stok di lokasi asal tidak mencukupi untuk dipindahkan');
		const shared = {
			workspaceId: context.workspaceId,
			productId: params.productId,
			reason: 'transfer',
			note: params.note ?? null,
			batch: params.batch ?? null,
			expiresOn: params.expiresOn ?? null,
			...provenance(context)
		};
		await db.insert(stockMovements).values([
			{
				...shared,
				qtyDelta: `-${params.qty}`,
				locationId: params.fromLocationId ?? null,
				sourceKey: `proposal:${context.proposalId}:out`
			},
			{
				...shared,
				qtyDelta: params.qty,
				locationId: params.toLocationId ?? null,
				sourceKey: `proposal:${context.proposalId}:in`
			}
		]);
		await db
			.update(products)
			.set({ version: sql`${products.version} + 1`, updatedAt: sql`now()` })
			.where(and(eq(products.workspaceId, context.workspaceId), eq(products.id, params.productId)));
		return {
			entityType: 'product',
			entityId: params.productId,
			before: { fromLocationId: params.fromLocationId ?? null },
			after: { toLocationId: params.toLocationId ?? null, qty: params.qty }
		};
	}
});

const productImportRowSchema = z
	.object({
		rowNo: z.number().int().min(1).max(MAX_IMPORT_ROWS),
		sku: optionalText(60).nullable().optional(),
		name: text(120),
		unit: text(20).default('pcs'),
		sellPriceIdr: priceIdr.nullable().optional(),
		initialStock: quantity.nullable().optional(),
		minStock: quantity.default('0'),
		reorderQty: quantity.default('0'),
		locationName: optionalText(80).nullable().optional(),
		batch: optionalText(60).nullable().optional(),
		expiresOn: z.iso.date().nullable().optional()
	})
	.strict();

const supplierImportRowSchema = z
	.object({
		rowNo: z.number().int().min(1).max(MAX_IMPORT_ROWS),
		name: text(120),
		phoneE164: phoneE164.nullable().optional(),
		email: z.email().max(254).nullable().optional(),
		address: optionalText(500).nullable().optional(),
		leadTimeDays: z.number().int().min(0).max(365).nullable().optional(),
		notes: optionalText(1000).nullable().optional(),
		...extraChannelFields
	})
	.strict();

const catalogImportProducts = define({
	type: 'catalog.import_products',
	risk: 'R1',
	resolveRisk: async (params, db) => {
		const hasInitialStock = params.rows.some((r) => r.initialStock && Number(r.initialStock) > 0);
		if (hasInitialStock) return 'R2';
		if (params.duplicateMode === 'update') {
			const skus = params.rows.map((r) => r.sku).filter((s): s is string => Boolean(s));
			if (skus.length > 0) {
				const existing = await db
					.select({ id: products.id })
					.from(products)
					.where(
						and(
							inArray(
								sql`lower(${products.sku})`,
								skus.map((sku) => sku.toLowerCase())
							),
							isNull(products.archivedAt)
						)
					)
					.limit(1);
				if (existing.length > 0) return 'R2';
			}
		}
		return 'R1';
	},
	schema: z
		.object({
			duplicateMode: z.enum(['skip', 'update']),
			rows: z.array(productImportRowSchema).min(1).max(MAX_IMPORT_ROWS)
		})
		.strict(),
	describe: async (params, db) => {
		const stockRows = params.rows.filter(
			(r) => r.initialStock && Number(r.initialStock) > 0
		).length;
		const single = params.rows.length === 1 ? params.rows[0] : null;
		const [singleMatch] = single?.sku
			? await db
					.select({ archivedAt: products.archivedAt })
					.from(products)
					.where(sql`lower(${products.sku}) = lower(${single.sku})`)
					.orderBy(sql`${products.archivedAt} NULLS FIRST`)
					.limit(1)
			: [];
		const singleLabel = single ? `${single.name}${single.sku ? ` (${single.sku})` : ''}` : '';
		const previewLines = params.rows.slice(0, 3).map((r) => {
			const parts = [
				`${r.name}${r.sku ? ` (${r.sku})` : ''}`,
				r.sellPriceIdr != null ? rupiah(r.sellPriceIdr) : null,
				r.initialStock && Number(r.initialStock) > 0
					? `stok awal ${r.initialStock} ${r.unit ?? 'pcs'}`
					: null
			].filter(Boolean);
			return parts.join(' · ');
		});
		if (params.rows.length > 3) previewLines.push(`+${params.rows.length - 3} produk lainnya`);
		return {
			summary: singleMatch?.archivedAt
				? `Impor produk ${singleLabel}: SKU milik produk yang diarsipkan, baris akan ditolak`
				: single && !singleMatch
					? `Tambah produk ${singleLabel}`
					: single && params.duplicateMode === 'update'
						? `Perbarui produk ${singleLabel}`
						: `Impor CSV ${params.rows.length} baris produk (${params.duplicateMode === 'update' ? 'perbarui duplikat' : 'lewati duplikat'})`,
			impacts: [
				...previewLines,
				...(params.duplicateMode === 'update'
					? [
							'Memperbarui nama, satuan, stok minimum, atau harga jual produk yang SKU-nya sudah ada.'
						]
					: []),
				...(stockRows > 0
					? [
							`Mencatat stok awal untuk produk baru dari ${stockRows} baris ke buku besar pergerakan stok.`
						]
					: [])
			]
		};
	},
	execute: async (db, params, context) => {
		const [existingProducts, existingLocations] = await Promise.all([
			db
				.select({
					id: products.id,
					sku: products.sku,
					name: products.name,
					archivedAt: products.archivedAt
				})
				.from(products)
				.where(eq(products.workspaceId, context.workspaceId)),
			db
				.select({ id: stockLocations.id, name: stockLocations.name })
				.from(stockLocations)
				.where(eq(stockLocations.workspaceId, context.workspaceId))
		]);

		const skuMap = new Map<string, { id: string; name: string; archivedAt: Date | null }>();
		const nameMap = new Map<string, { id: string; name: string; archivedAt: Date | null }>();
		const nameKey = (name: string) => name.trim().toLowerCase();
		for (const p of existingProducts) {
			const taken = p.sku ? skuMap.get(p.sku.toLowerCase()) : undefined;
			if (p.sku && (!taken || taken.archivedAt)) {
				skuMap.set(p.sku.toLowerCase(), { id: p.id, name: p.name, archivedAt: p.archivedAt });
			}
			if (!p.archivedAt) nameMap.set(nameKey(p.name), { id: p.id, name: p.name, archivedAt: null });
		}
		const locMap = new Map<string, string>();
		for (const loc of existingLocations) {
			locMap.set(loc.name.trim().toLowerCase(), loc.id);
		}

		let imported = 0;
		let updated = 0;
		let skipped = 0;
		let failed = 0;
		let firstEntityId = context.workspaceId;
		const rowResults: Array<{
			rowNo: number;
			label: string;
			status: 'diimpor' | 'diperbarui' | 'dilewati' | 'galat';
			reason?: string;
		}> = [];

		for (const row of params.rows) {
			const skuKey = row.sku ? row.sku.toLowerCase() : null;
			const existing = skuKey ? skuMap.get(skuKey) : nameMap.get(nameKey(row.name));
			let locationId: string | null = null;
			if (row.locationName) {
				locationId = locMap.get(row.locationName.trim().toLowerCase()) ?? null;
				if (!locationId) {
					failed += 1;
					rowResults.push({
						rowNo: row.rowNo,
						label: row.name,
						status: 'galat',
						reason: `Lokasi "${row.locationName}" tidak ditemukan.`
					});
					continue;
				}
			}

			if (existing && existing.archivedAt) {
				failed += 1;
				rowResults.push({
					rowNo: row.rowNo,
					label: row.name,
					status: 'galat',
					reason: `SKU "${row.sku}" milik produk "${existing.name}" yang diarsipkan. Pulihkan produk itu di Stok › Diarsipkan, lalu impor ulang.`
				});
				continue;
			}

			if (existing && params.duplicateMode === 'skip') {
				skipped += 1;
				rowResults.push({
					rowNo: row.rowNo,
					label: row.name,
					status: 'dilewati',
					reason: row.sku ? `SKU "${row.sku}" sudah ada.` : `Produk "${row.name}" sudah ada.`
				});
				continue;
			}

			await db.execute(sql`SAVEPOINT catalog_import_row`);
			try {
				let targetId: string;
				const hasStock = Boolean(row.initialStock && Number(row.initialStock) > 0);
				if (existing) {
					await db
						.update(products)
						.set({
							name: row.name,
							unit: row.unit,
							minStock: row.minStock,
							reorderQty: row.reorderQty,
							...(row.sellPriceIdr !== undefined && row.sellPriceIdr !== null
								? { sellPriceIdr: row.sellPriceIdr }
								: {}),
							version: sql`${products.version} + 1`,
							updatedAt: sql`now()`
						})
						.where(
							and(eq(products.workspaceId, context.workspaceId), eq(products.id, existing.id))
						);
					targetId = existing.id;
					if (firstEntityId === context.workspaceId) firstEntityId = targetId;
					updated += 1;
					rowResults.push({
						rowNo: row.rowNo,
						label: row.name,
						status: 'diperbarui',
						...(hasStock ? { reason: 'Stok awal dilewati karena produk sudah ada.' } : {})
					});
				} else {
					const [created] = await db
						.insert(products)
						.values({
							workspaceId: context.workspaceId,
							sku: row.sku ?? null,
							name: row.name,
							unit: row.unit,
							minStock: row.minStock,
							reorderQty: row.reorderQty,
							sellPriceIdr: row.sellPriceIdr ?? null,
							...provenance(context)
						})
						.returning({ id: products.id });
					targetId = created.id;
					const known = { id: targetId, name: row.name, archivedAt: null };
					if (skuKey) skuMap.set(skuKey, known);
					else nameMap.set(nameKey(row.name), known);
					if (firstEntityId === context.workspaceId) firstEntityId = targetId;
					imported += 1;
					rowResults.push({ rowNo: row.rowNo, label: row.name, status: 'diimpor' });
				}

				if (!existing && hasStock && row.initialStock) {
					await db
						.insert(stockMovements)
						.values({
							workspaceId: context.workspaceId,
							productId: targetId,
							qtyDelta: row.initialStock,
							reason: 'penyesuaian',
							sourceKey: `import:${context.proposalId}:${row.rowNo}`,
							note: 'Stok awal dari impor CSV',
							locationId,
							batch: row.batch ?? null,
							expiresOn: row.expiresOn ?? null,
							...provenance(context)
						})
						.onConflictDoNothing();
					await db
						.update(products)
						.set({ version: sql`${products.version} + 1`, updatedAt: sql`now()` })
						.where(and(eq(products.workspaceId, context.workspaceId), eq(products.id, targetId)));
				}
				await db.execute(sql`RELEASE SAVEPOINT catalog_import_row`);
			} catch (err) {
				await db.execute(sql`ROLLBACK TO SAVEPOINT catalog_import_row`);
				failed += 1;
				rowResults.push({
					rowNo: row.rowNo,
					label: row.name,
					status: 'galat',
					reason: err instanceof Error ? err.message : 'Gagal menyimpan baris.'
				});
			}
		}

		return {
			entityType: 'product',
			entityId: firstEntityId,
			before: null,
			after: {
				imported,
				updated,
				skipped,
				failed,
				rows: rowResults
			}
		};
	}
});

const catalogImportSuppliers = define({
	type: 'catalog.import_suppliers',
	risk: 'R1',
	resolveRisk: async (params, db) => {
		if (params.duplicateMode !== 'update') return 'R1';
		const names = params.rows.map((r) => r.name.trim().toLowerCase());
		if (names.length === 0) return 'R1';
		const existing = await db
			.select({ name: suppliers.name })
			.from(suppliers)
			.where(isNull(suppliers.archivedAt));
		const nameSet = new Set(existing.map((s) => s.name.trim().toLowerCase()));
		return names.some((n) => nameSet.has(n)) ? 'R2' : 'R1';
	},
	schema: z
		.object({
			duplicateMode: z.enum(['skip', 'update']),
			rows: z.array(supplierImportRowSchema).min(1).max(MAX_IMPORT_ROWS)
		})
		.strict(),
	describe: (params) => ({
		summary: `Impor CSV ${params.rows.length} baris pemasok (${params.duplicateMode === 'update' ? 'perbarui duplikat' : 'lewati duplikat'})`,
		impacts: [
			'Menambahkan daftar pemasok baru ke workspace.',
			...(params.duplicateMode === 'update'
				? ['Memperbarui kontak, alamat, dan lama pengiriman pemasok yang sudah terdaftar.']
				: [])
		]
	}),
	execute: async (db, params, context) => {
		const existingSuppliers = await db
			.select({ id: suppliers.id, name: suppliers.name })
			.from(suppliers)
			.where(and(eq(suppliers.workspaceId, context.workspaceId), isNull(suppliers.archivedAt)));

		const nameMap = new Map<string, string>();
		for (const s of existingSuppliers) {
			nameMap.set(s.name.trim().toLowerCase(), s.id);
		}

		let imported = 0;
		let updated = 0;
		let skipped = 0;
		let failed = 0;
		let firstEntityId = context.workspaceId;
		const rowResults: Array<{
			rowNo: number;
			label: string;
			status: 'diimpor' | 'diperbarui' | 'dilewati' | 'galat';
			reason?: string;
		}> = [];

		for (const row of params.rows) {
			const nameKey = row.name.trim().toLowerCase();
			const existingId = nameMap.get(nameKey);
			if (existingId && params.duplicateMode === 'skip') {
				skipped += 1;
				rowResults.push({
					rowNo: row.rowNo,
					label: row.name,
					status: 'dilewati',
					reason: 'Nama pemasok sudah terdaftar.'
				});
				continue;
			}

			await db.execute(sql`SAVEPOINT supplier_import_row`);
			try {
				const { channels } = splitChannels(row);
				const channelValues = { whatsapp: row.phoneE164, email: row.email, ...channels };
				if (existingId) {
					await db
						.update(suppliers)
						.set({
							...(row.phoneE164 !== undefined ? { phoneE164: row.phoneE164 } : {}),
							...(row.email !== undefined ? { email: row.email } : {}),
							...(row.address !== undefined ? { address: row.address } : {}),
							...(row.leadTimeDays !== undefined ? { leadTimeDays: row.leadTimeDays } : {}),
							...(row.notes !== undefined ? { notes: row.notes } : {}),
							version: sql`${suppliers.version} + 1`,
							updatedAt: sql`now()`
						})
						.where(
							and(eq(suppliers.workspaceId, context.workspaceId), eq(suppliers.id, existingId))
						);
					await setPrimaryChannels(db, context, { supplierId: existingId }, channelValues);
					if (firstEntityId === context.workspaceId) firstEntityId = existingId;
					updated += 1;
					rowResults.push({ rowNo: row.rowNo, label: row.name, status: 'diperbarui' });
				} else {
					const [created] = await db
						.insert(suppliers)
						.values({
							workspaceId: context.workspaceId,
							name: row.name,
							phoneE164: row.phoneE164 ?? null,
							email: row.email ?? null,
							address: row.address ?? null,
							leadTimeDays: row.leadTimeDays ?? null,
							notes: row.notes ?? null,
							...provenance(context)
						})
						.returning({ id: suppliers.id });
					await setPrimaryChannels(db, context, { supplierId: created.id }, channelValues);
					nameMap.set(nameKey, created.id);
					if (firstEntityId === context.workspaceId) firstEntityId = created.id;
					imported += 1;
					rowResults.push({ rowNo: row.rowNo, label: row.name, status: 'diimpor' });
				}
				await db.execute(sql`RELEASE SAVEPOINT supplier_import_row`);
			} catch (err) {
				await db.execute(sql`ROLLBACK TO SAVEPOINT supplier_import_row`);
				failed += 1;
				rowResults.push({
					rowNo: row.rowNo,
					label: row.name,
					status: 'galat',
					reason: err instanceof Error ? err.message : 'Gagal menyimpan pemasok.'
				});
			}
		}

		return {
			entityType: 'supplier',
			entityId: firstEntityId,
			before: null,
			after: {
				imported,
				updated,
				skipped,
				failed,
				rows: rowResults
			}
		};
	}
});

export const purchasingStockActions: ActionDefinition[] = [
	supplierCreate,
	supplierPriceSet,
	poCreateDraft,
	poPlace,
	poReceive,
	stockLocationCreate,
	stockAdjust,
	stockCount,
	stockTransfer,
	catalogImportProducts,
	catalogImportSuppliers
];
