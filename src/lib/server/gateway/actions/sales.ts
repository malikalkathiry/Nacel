import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	channelKindLabels,
	channelKinds,
	isValidChannelValue,
	normalizeChannelValue,
	personChannelKinds
} from '../../../contact-channels.js';
import { hasCensoredBuyer, maskTail, normalizeChannelHandle } from '../../../sales/censor.js';
import {
	MAX_IMPORT_ROWS,
	classifyImportRows,
	importChannels,
	importCommitModes,
	type ClassifiedImportRow
} from '../../../sales/import.js';
import {
	canTransitionSalesStatus,
	salesChannelLabels,
	salesChannels,
	salesOrderStatusLabels,
	settableSalesStatuses,
	type SalesOrderStatus
} from '../../../sales/orders.js';
import type { Database } from '../../db/context.js';
import {
	contactIdentities,
	contacts,
	products,
	channelListings,
	salesImportBatches,
	salesImportRows,
	salesOrderLines,
	salesOrders,
	stockAvailable,
	stockMovements
} from '../../db/schema.js';
import {
	ActionError,
	type ActionContext,
	type ActionDefinition,
	type BaseTarget
} from '../types.js';
import {
	define,
	fromMillis,
	optionalText,
	orderTotal,
	priceIdr,
	provenance,
	quantity,
	requireLocation,
	rupiah,
	text,
	toMillis
} from './shared.js';

async function salesOrderStockTargets(
	db: Database,
	orderId: string,
	lineIds: string[]
): Promise<BaseTarget[]> {
	const rows = await db
		.select({ productId: salesOrderLines.productId })
		.from(salesOrderLines)
		.where(and(eq(salesOrderLines.orderId, orderId), inArray(salesOrderLines.id, lineIds)));
	const productIds = [...new Set(rows.map((row) => row.productId))].sort();
	return [
		{ table: 'sales_orders', id: orderId },
		...productIds.map((id) => ({ table: 'products' as const, id }))
	];
}

const salesOrderLineInput = z
	.object({
		productId: z.uuid(),
		qty: quantity.refine((value) => Number(value) > 0),
		unitPriceIdr: priceIdr
	})
	.strict();

const salesOrderCreate = define({
	type: 'sales_order.create',
	risk: 'R1',
	schema: z
		.object({
			channel: z.enum(salesChannels),
			externalRef: optionalText(120),
			contactId: z.uuid().optional(),
			buyerName: optionalText(120),
			buyerPhone: optionalText(32),
			buyerHandle: optionalText(120),
			buyerHandleKind: z.enum(channelKinds).optional(),
			orderedOn: z.iso.date().optional(),
			targetOn: z.iso.date().optional(),
			note: optionalText(500),
			lines: z
				.array(salesOrderLineInput)
				.min(1)
				.max(50)
				.refine((lines) => new Set(lines.map((line) => line.productId)).size === lines.length)
		})
		.strict()
		.refine((value) => Boolean(value.buyerName || value.contactId), { path: ['buyerName'] })
		.refine((value) => !value.buyerHandleKind || value.buyerHandle, { path: ['buyerHandleKind'] }),
	describe: async (params, db) => {
		const total = await orderTotal(db, params.lines);
		const channel = salesChannelLabels[params.channel];
		const stock = await db
			.select({
				productId: products.id,
				name: products.name,
				unit: products.unit,
				committed: stockAvailable.quantityCommitted,
				available: stockAvailable.quantityAvailable
			})
			.from(products)
			.innerJoin(stockAvailable, eq(stockAvailable.productId, products.id))
			.where(
				inArray(
					products.id,
					params.lines.map((line) => line.productId)
				)
			);
		const byProduct = new Map(stock.map((row) => [row.productId, row]));
		const shortages = params.lines.flatMap((line) => {
			const row = byProduct.get(line.productId);
			if (!row || toMillis(row.available) >= toMillis(line.qty)) return [];
			return [
				`Peringatan: ${row.name} tersedia ${Number(row.available)} ${row.unit} (Dialokasikan ${Number(row.committed)}), pesanan ini meminta ${line.qty}. Pesanan tetap dibuat.`
			];
		});
		return {
			summary: `Buat pesanan ${channel}: ${params.lines.length} barang, ${rupiah(total)}`,
			impacts: [
				'Membuat satu pesanan berstatus Menunggu. Stok belum berubah, tetapi jumlahnya langsung dihitung sebagai Dialokasikan.',
				'Baris pesanan tidak dapat diubah. Untuk mengubah jumlah, batalkan pesanan lalu buat ulang dengan nomor kanal yang sama.',
				...shortages.slice(0, 5)
			]
		};
	},
	execute: async (db, params, context) => {
		let buyerName = params.buyerName;
		let buyerPhone = params.buyerPhone ?? null;
		if (params.contactId) {
			const [contact] = await db
				.select({
					id: contacts.id,
					name: contacts.name,
					phoneE164: contacts.phoneE164,
					archivedAt: contacts.archivedAt
				})
				.from(contacts)
				.where(
					and(eq(contacts.workspaceId, context.workspaceId), eq(contacts.id, params.contactId))
				);
			if (!contact || contact.archivedAt)
				throw new ActionError('Kontak tidak ditemukan atau sudah diarsipkan');
			buyerName ??= contact.name;
			buyerPhone ??= contact.phoneE164 ?? null;
		}
		if (!buyerName) throw new ActionError('Nama pembeli wajib diisi');

		const buyerCensored = hasCensoredBuyer({
			buyerName,
			buyerPhone,
			buyerHandle: params.buyerHandle
		});
		if (buyerCensored && params.contactId)
			throw new ActionError('Pembeli tersensor tidak boleh ditautkan ke kontak');
		const buyerHandleKind = params.buyerHandle ? (params.buyerHandleKind ?? params.channel) : null;
		let buyerHandle = params.buyerHandle ?? null;
		if (buyerHandle && buyerHandleKind && !buyerCensored) {
			if ((personChannelKinds as readonly string[]).includes(buyerHandleKind))
				buyerHandle = normalizeChannelValue(buyerHandleKind, buyerHandle);
			if (!isValidChannelValue(buyerHandleKind, buyerHandle))
				throw new ActionError(`Handle ${channelKindLabels[buyerHandleKind]} pembeli tidak valid`);
		}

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

		await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`so:${context.workspaceId}`}))`);
		const next = await db.execute<{ seq: number }>(sql`
			SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM sales_orders WHERE workspace_id = ${context.workspaceId}
		`);
		const seq = Number(next.rows[0].seq);
		const orderNumber = `SO-${String(seq).padStart(4, '0')}`;
		const total = await orderTotal(db, params.lines);
		const prov = provenance(context);
		const inserted = await db.execute<{ id: string; number: string }>(sql`
			INSERT INTO sales_orders (
				workspace_id, seq, number, channel, external_ref, contact_id,
				buyer_name, buyer_phone, buyer_handle, buyer_handle_kind, buyer_censored,
				total_idr, ordered_on, target_on, note,
				created_by_type, created_by_id, created_by_proposal_id
			) VALUES (
				${context.workspaceId},
				${seq},
				${orderNumber},
				${params.channel},
				${params.externalRef ?? null},
				${params.contactId ?? null},
				${buyerName},
				${buyerPhone},
				${buyerHandle},
				${buyerHandleKind},
				${buyerCensored},
				${total},
				COALESCE(${params.orderedOn ?? null}::date, workspace_today()),
				${params.targetOn ?? null}::date,
				${params.note ?? null},
				${prov.createdByType},
				${prov.createdById},
				${prov.createdByProposalId}
			)
			ON CONFLICT (workspace_id, channel, lower(external_ref))
			WHERE external_ref IS NOT NULL AND status <> 'dibatalkan'
			DO NOTHING
			RETURNING id, number
		`);
		const order = inserted.rows[0];
		if (!order) throw new ActionError('Nomor referensi kanal sudah dipakai pesanan lain');

		await db.insert(salesOrderLines).values(
			params.lines.map((line) => ({
				workspaceId: context.workspaceId,
				orderId: order.id,
				productId: line.productId,
				qty: line.qty,
				unitPriceIdr: line.unitPriceIdr
			}))
		);

		return {
			entityType: 'sales_order',
			entityId: order.id,
			before: null,
			after: {
				number: order.number,
				channel: params.channel,
				status: 'menunggu',
				totalIdr: total,
				buyerCensored,
				lines: params.lines.length
			}
		};
	}
});

const salesOrderSetStatus = define({
	type: 'sales_order.set_status',
	risk: 'R1',
	riskFor: (params) =>
		params.status === 'selesai' || params.status === 'dibatalkan' ? 'R2' : 'R1',
	schema: z
		.object({
			orderId: z.uuid(),
			status: z.enum(settableSalesStatuses)
		})
		.strict(),
	describe: async (params, db) => {
		const [order] = await db
			.select({ number: salesOrders.number, status: salesOrders.status })
			.from(salesOrders)
			.where(eq(salesOrders.id, params.orderId));
		const nextLabel = salesOrderStatusLabels[params.status];
		return {
			summary: `Ubah status ${order?.number ?? 'pesanan'} ke ${nextLabel}`,
			impacts:
				params.status === 'dibatalkan'
					? [
							'Membatalkan pesanan secara final. Tidak ada stok yang berubah dan alokasinya dilepas.',
							'Nomor referensi kanal pesanan ini bisa dipakai lagi oleh pesanan pengganti.'
						]
					: params.status === 'selesai'
						? ['Menandai pesanan selesai setelah semua barang dikirim.']
						: [`Mengubah status pesanan menjadi ${nextLabel}.`]
		};
	},
	baseTargets: (params) => [{ table: 'sales_orders', id: params.orderId }],
	execute: async (db, params, context) => {
		const [order] = await db
			.select({
				id: salesOrders.id,
				number: salesOrders.number,
				status: salesOrders.status
			})
			.from(salesOrders)
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			)
			.for('update');
		if (!order) throw new ActionError('Pesanan tidak ditemukan');

		const lines = await db
			.select({
				qty: salesOrderLines.qty,
				shippedQty: salesOrderLines.shippedQty,
				canceledQty: salesOrderLines.canceledQty
			})
			.from(salesOrderLines)
			.where(
				and(
					eq(salesOrderLines.workspaceId, context.workspaceId),
					eq(salesOrderLines.orderId, params.orderId)
				)
			);
		const totalShipped = lines.reduce((sum, line) => sum + toMillis(line.shippedQty), 0);
		const allShipped =
			lines.length > 0 &&
			lines.every(
				(line) => toMillis(line.shippedQty) + toMillis(line.canceledQty) >= toMillis(line.qty)
			);

		if (
			!canTransitionSalesStatus(order.status as SalesOrderStatus, params.status, {
				totalShipped,
				allShipped
			})
		) {
			throw new ActionError(
				`Status tidak bisa diubah dari ${salesOrderStatusLabels[order.status as SalesOrderStatus] ?? order.status} ke ${salesOrderStatusLabels[params.status]}`
			);
		}

		await db
			.update(salesOrders)
			.set({
				status: params.status,
				version: sql`${salesOrders.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			);

		return {
			entityType: 'sales_order',
			entityId: params.orderId,
			before: { status: order.status },
			after: { status: params.status, number: order.number }
		};
	}
});

const salesOrderMovementLine = z
	.object({
		lineId: z.uuid(),
		qty: quantity.refine((value) => Number(value) > 0),
		locationId: z.uuid().optional(),
		batch: optionalText(60),
		expiresOn: z.iso.date().optional()
	})
	.strict();

const salesOrderShip = define({
	type: 'sales_order.ship',
	risk: 'R2',
	schema: z
		.object({
			orderId: z.uuid(),
			lines: z
				.array(salesOrderMovementLine)
				.min(1)
				.max(50)
				.refine((lines) => new Set(lines.map((line) => line.lineId)).size === lines.length)
		})
		.strict(),
	describe: async (params, db) => {
		const [order] = await db
			.select({ number: salesOrders.number })
			.from(salesOrders)
			.where(eq(salesOrders.id, params.orderId));
		const lineIds = params.lines.map((l) => l.lineId);
		const lineRows = await db
			.select({
				lineId: salesOrderLines.id,
				productName: products.name,
				sku: products.sku,
				unit: products.unit,
				onHand: stockAvailable.quantitySellable
			})
			.from(salesOrderLines)
			.innerJoin(products, eq(products.id, salesOrderLines.productId))
			.innerJoin(stockAvailable, eq(stockAvailable.productId, products.id))
			.where(inArray(salesOrderLines.id, lineIds));
		const byLine = new Map(lineRows.map((r) => [r.lineId, r]));
		const itemImpacts = params.lines.slice(0, 5).map((line) => {
			const info = byLine.get(line.lineId);
			if (!info) return `Baris ${line.lineId}: -${line.qty}`;
			const before = Number(info.onHand);
			const after = before - Number(line.qty);
			return `${info.productName}${info.sku ? ` (${info.sku})` : ''}: -${line.qty} ${info.unit} (Stok ${before} → ${after})`;
		});
		if (params.lines.length > 5) itemImpacts.push(`+${params.lines.length - 5} baris lainnya`);
		return {
			summary: `Kirim barang ${order?.number ?? 'pesanan'}: ${params.lines.length} baris`,
			impacts: [
				...itemImpacts,
				'Memotong stok produk sesuai jumlah dikirim (eksplisit atau FEFO otomatis).',
				'Status menjadi Dikirim bila semua baris penuh, atau Diproses bila parsial.'
			]
		};
	},
	resolveBaseTargets: (params, db) =>
		salesOrderStockTargets(
			db,
			params.orderId,
			params.lines.map((line) => line.lineId)
		),
	execute: async (db, params, context) => {
		const [order] = await db
			.select({
				id: salesOrders.id,
				number: salesOrders.number,
				status: salesOrders.status
			})
			.from(salesOrders)
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			)
			.for('update');
		if (!order) throw new ActionError('Pesanan tidak ditemukan');
		if (order.status !== 'menunggu' && order.status !== 'diproses')
			throw new ActionError('Pesanan hanya bisa dikirim saat berstatus Menunggu atau Diproses');

		const lines = await db
			.select()
			.from(salesOrderLines)
			.where(
				and(
					eq(salesOrderLines.workspaceId, context.workspaceId),
					eq(salesOrderLines.orderId, params.orderId)
				)
			)
			.for('update');
		const byId = new Map(lines.map((line) => [line.id, line]));
		const productIdSet = new Set<string>();

		for (const entry of params.lines) {
			const line = byId.get(entry.lineId);
			if (!line) throw new ActionError('Baris pesanan tidak ditemukan');
			const remaining = toMillis(line.qty) - toMillis(line.shippedQty) - toMillis(line.canceledQty);
			if (toMillis(entry.qty) > remaining)
				throw new ActionError('Jumlah dikirim melebihi sisa pesanan');
			productIdSet.add(line.productId);
		}

		const sortedProductIds = [...productIdSet].sort();
		const lockedProducts = await db
			.select({ id: products.id, archivedAt: products.archivedAt })
			.from(products)
			.where(
				and(eq(products.workspaceId, context.workspaceId), inArray(products.id, sortedProductIds))
			)
			.orderBy(products.id)
			.for('update');
		if (
			lockedProducts.length !== sortedProductIds.length ||
			lockedProducts.some((p) => p.archivedAt)
		)
			throw new ActionError('Ada produk yang tidak ditemukan atau sudah diarsipkan');

		const shippedDelta = new Map<string, number>();

		for (const entry of params.lines) {
			const line = byId.get(entry.lineId)!;
			const need = toMillis(entry.qty);
			const explicit = Boolean(entry.locationId || entry.batch || entry.expiresOn);

			if (explicit) {
				await requireLocation(db, context.workspaceId, entry.locationId, { sellable: true });
				const balance = await db.execute<{ bucket: string }>(sql`
					SELECT COALESCE(SUM(qty_delta), 0)::text AS bucket
					FROM stock_movements
					WHERE workspace_id = ${context.workspaceId}
						AND product_id = ${line.productId}
						AND location_id IS NOT DISTINCT FROM ${entry.locationId ?? null}::uuid
						AND batch IS NOT DISTINCT FROM ${entry.batch ?? null}::text
						AND expires_on IS NOT DISTINCT FROM ${entry.expiresOn ?? null}::date
				`);
				if (toMillis(balance.rows[0].bucket) < need)
					throw new ActionError('Stok di lokasi dan batch ini tidak mencukupi');

				await db.insert(stockMovements).values({
					workspaceId: context.workspaceId,
					productId: line.productId,
					qtyDelta: `-${fromMillis(need)}`,
					reason: 'penjualan',
					sourceKey: `proposal:${context.proposalId}:${line.id}:0`,
					soLineId: line.id,
					locationId: entry.locationId ?? null,
					batch: entry.batch ?? null,
					expiresOn: entry.expiresOn ?? null,
					...provenance(context)
				});
			} else {
				await deductStockFefo(
					db,
					context,
					line.productId,
					line.id,
					need,
					`proposal:${context.proposalId}:${line.id}`
				);
			}

			await db
				.update(salesOrderLines)
				.set({ shippedQty: sql`${salesOrderLines.shippedQty} + ${entry.qty}::numeric` })
				.where(
					and(eq(salesOrderLines.workspaceId, context.workspaceId), eq(salesOrderLines.id, line.id))
				);
			shippedDelta.set(line.id, need);
		}

		await db
			.update(products)
			.set({ version: sql`${products.version} + 1`, updatedAt: sql`now()` })
			.where(
				and(eq(products.workspaceId, context.workspaceId), inArray(products.id, sortedProductIds))
			);

		const complete = lines.every(
			(line) =>
				toMillis(line.shippedQty) + toMillis(line.canceledQty) + (shippedDelta.get(line.id) ?? 0) >=
				toMillis(line.qty)
		);
		const nextStatus: SalesOrderStatus = complete ? 'dikirim' : 'diproses';
		await db
			.update(salesOrders)
			.set({
				status: nextStatus,
				version: sql`${salesOrders.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			);

		return {
			entityType: 'sales_order',
			entityId: params.orderId,
			before: { status: order.status },
			after: { status: nextStatus, number: order.number, linesShipped: params.lines.length }
		};
	}
});

const salesOrderReturnLine = salesOrderMovementLine
	.extend({ condition: z.enum(['baik', 'rusak']).default('baik') })
	.strict();

const salesOrderReturn = define({
	type: 'sales_order.return',
	risk: 'R2',
	schema: z
		.object({
			orderId: z.uuid(),
			lines: z
				.array(salesOrderReturnLine)
				.min(1)
				.max(50)
				.refine((lines) => new Set(lines.map((line) => line.lineId)).size === lines.length)
		})
		.strict(),
	describe: async (params, db) => {
		const [order] = await db
			.select({ number: salesOrders.number })
			.from(salesOrders)
			.where(eq(salesOrders.id, params.orderId));
		return {
			summary: `Catat retur ${order?.number ?? 'pesanan'}: ${params.lines.length} baris`,
			impacts: [
				'Mengembalikan stok ke bucket pengiriman asal di buku stok.',
				'Baris berkondisi Rusak dicatat masuk lalu langsung dicatat rusak, jadi stok jual tidak bertambah.',
				'Status menjadi Diretur bila seluruh barang terkirim diretur; retur parsial mempertahankan status pesanan.'
			]
		};
	},
	resolveBaseTargets: (params, db) =>
		salesOrderStockTargets(
			db,
			params.orderId,
			params.lines.map((line) => line.lineId)
		),
	execute: async (db, params, context) => {
		const [order] = await db
			.select({
				id: salesOrders.id,
				number: salesOrders.number,
				status: salesOrders.status
			})
			.from(salesOrders)
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			)
			.for('update');
		if (!order) throw new ActionError('Pesanan tidak ditemukan');
		if (order.status !== 'dikirim' && order.status !== 'selesai')
			throw new ActionError(
				'Retur hanya bisa dicatat untuk pesanan berstatus Dikirim atau Selesai'
			);

		const lines = await db
			.select()
			.from(salesOrderLines)
			.where(
				and(
					eq(salesOrderLines.workspaceId, context.workspaceId),
					eq(salesOrderLines.orderId, params.orderId)
				)
			)
			.for('update');
		const byId = new Map(lines.map((line) => [line.id, line]));
		const productIdSet = new Set<string>();

		for (const entry of params.lines) {
			const line = byId.get(entry.lineId);
			if (!line) throw new ActionError('Baris pesanan tidak ditemukan');
			const returnable = toMillis(line.shippedQty) - toMillis(line.returnedQty);
			if (toMillis(entry.qty) > returnable)
				throw new ActionError('Jumlah retur melebihi jumlah barang terkirim');
			productIdSet.add(line.productId);
		}

		const sortedProductIds = [...productIdSet].sort();
		await db
			.select({ id: products.id })
			.from(products)
			.where(
				and(eq(products.workspaceId, context.workspaceId), inArray(products.id, sortedProductIds))
			)
			.orderBy(products.id)
			.for('update');

		const returnedDelta = new Map<string, number>();
		const restored: {
			locationId: string | null;
			batch: string | null;
			expiresOn: string | null;
			amount: number;
			index: number;
		}[] = [];

		for (const entry of params.lines) {
			const line = byId.get(entry.lineId)!;
			const need = toMillis(entry.qty);
			const explicit = Boolean(entry.locationId || entry.batch || entry.expiresOn);

			const shippedBuckets = await db.execute<{
				location_id: string | null;
				batch: string | null;
				expires_on: string | null;
				unreturned: string;
			}>(sql`
				SELECT location_id, batch, expires_on::text AS expires_on, SUM(-qty_delta)::text AS unreturned
				FROM stock_movements
				WHERE workspace_id = ${context.workspaceId}
					AND so_line_id = ${line.id}
					AND reason IN ('penjualan', 'retur')
				GROUP BY location_id, batch, expires_on
				HAVING SUM(-qty_delta) > 0
				ORDER BY expires_on DESC NULLS FIRST, location_id DESC NULLS FIRST, batch DESC NULLS FIRST
			`);

			if (explicit) {
				await requireLocation(db, context.workspaceId, entry.locationId);
				const targetLocation = entry.locationId ?? null;
				const targetBatch = entry.batch ?? null;
				const targetExpiry = entry.expiresOn ?? null;
				const matched = shippedBuckets.rows.find(
					(bucket) =>
						bucket.location_id === targetLocation &&
						bucket.batch === targetBatch &&
						bucket.expires_on === targetExpiry
				);
				if (!matched || toMillis(matched.unreturned) < need)
					throw new ActionError(
						'Jumlah retur melebihi barang terkirim pada lokasi dan batch tersebut'
					);

				await db.insert(stockMovements).values({
					workspaceId: context.workspaceId,
					productId: line.productId,
					qtyDelta: fromMillis(need),
					reason: 'retur',
					sourceKey: `proposal:${context.proposalId}:${line.id}:0`,
					soLineId: line.id,
					locationId: targetLocation,
					batch: targetBatch,
					expiresOn: targetExpiry,
					...provenance(context)
				});
				restored.push({
					locationId: targetLocation,
					batch: targetBatch,
					expiresOn: targetExpiry,
					amount: need,
					index: 0
				});
			} else {
				let remainingNeed = need;
				const allocations: {
					locationId: string | null;
					batch: string | null;
					expiresOn: string | null;
					amount: number;
				}[] = [];

				for (const bucket of shippedBuckets.rows) {
					if (remainingNeed <= 0) break;
					const unreturned = toMillis(bucket.unreturned);
					if (unreturned <= 0) continue;
					const restore = Math.min(unreturned, remainingNeed);
					allocations.push({
						locationId: bucket.location_id,
						batch: bucket.batch,
						expiresOn: bucket.expires_on,
						amount: restore
					});
					remainingNeed -= restore;
				}
				if (remainingNeed > 0)
					throw new ActionError('Jumlah retur melebihi barang terkirim pada buku stok');

				for (let index = 0; index < allocations.length; index++) {
					const alloc = allocations[index];
					await db.insert(stockMovements).values({
						workspaceId: context.workspaceId,
						productId: line.productId,
						qtyDelta: fromMillis(alloc.amount),
						reason: 'retur',
						sourceKey: `proposal:${context.proposalId}:${line.id}:${index}`,
						soLineId: line.id,
						locationId: alloc.locationId,
						batch: alloc.batch,
						expiresOn: alloc.expiresOn,
						...provenance(context)
					});
					restored.push({ ...alloc, index });
				}
			}

			if (entry.condition === 'rusak') {
				for (const part of restored) {
					await db.insert(stockMovements).values({
						workspaceId: context.workspaceId,
						productId: line.productId,
						qtyDelta: `-${fromMillis(part.amount)}`,
						reason: 'rusak',
						sourceKey: `proposal:${context.proposalId}:${line.id}:r${part.index}`,
						note: 'Retur dalam kondisi rusak',
						soLineId: line.id,
						locationId: part.locationId,
						batch: part.batch,
						expiresOn: part.expiresOn,
						...provenance(context)
					});
				}
			}
			restored.length = 0;

			await db
				.update(salesOrderLines)
				.set({ returnedQty: sql`${salesOrderLines.returnedQty} + ${entry.qty}::numeric` })
				.where(
					and(eq(salesOrderLines.workspaceId, context.workspaceId), eq(salesOrderLines.id, line.id))
				);
			returnedDelta.set(line.id, need);
		}

		await db
			.update(products)
			.set({ version: sql`${products.version} + 1`, updatedAt: sql`now()` })
			.where(
				and(eq(products.workspaceId, context.workspaceId), inArray(products.id, sortedProductIds))
			);

		const allReturned = lines.every(
			(line) =>
				toMillis(line.returnedQty) + (returnedDelta.get(line.id) ?? 0) >= toMillis(line.shippedQty)
		);
		const nextStatus: SalesOrderStatus = allReturned ? 'diretur' : order.status;
		await db
			.update(salesOrders)
			.set({
				status: nextStatus,
				version: sql`${salesOrders.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			);

		return {
			entityType: 'sales_order',
			entityId: params.orderId,
			before: { status: order.status },
			after: { status: nextStatus, number: order.number, linesReturned: params.lines.length }
		};
	}
});

const salesOrderCancelRemaining = define({
	type: 'sales_order.cancel_remaining',
	risk: 'R2',
	schema: z.object({ orderId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [order] = await db
			.select({ number: salesOrders.number, totalIdr: salesOrders.totalIdr })
			.from(salesOrders)
			.where(eq(salesOrders.id, params.orderId));
		const lines = await db
			.select({
				productName: products.name,
				unit: products.unit,
				qty: salesOrderLines.qty,
				shippedQty: salesOrderLines.shippedQty,
				canceledQty: salesOrderLines.canceledQty,
				unitPriceIdr: salesOrderLines.unitPriceIdr
			})
			.from(salesOrderLines)
			.innerJoin(products, eq(products.id, salesOrderLines.productId))
			.where(eq(salesOrderLines.orderId, params.orderId));
		const open = lines.filter(
			(line) => toMillis(line.qty) - toMillis(line.shippedQty) - toMillis(line.canceledQty) > 0
		);
		const newTotal = lines.reduce(
			(sum, line) => sum + Math.round(Number(line.shippedQty) * line.unitPriceIdr),
			0
		);
		return {
			summary: `Batalkan sisa pesanan ${order?.number ?? ''}: ${open.length} baris`.trim(),
			impacts: [
				...open
					.slice(0, 5)
					.map(
						(line) =>
							`${line.productName}: sisa ${fromMillis(toMillis(line.qty) - toMillis(line.shippedQty) - toMillis(line.canceledQty))} ${line.unit} dibatalkan`
					),
				...(open.length > 5 ? [`+${open.length - 5} baris lainnya`] : []),
				`Total pesanan ${rupiah(order?.totalIdr ?? 0)} menjadi ${rupiah(newTotal)}. Alokasi sisa dilepas dan tidak ada stok yang berubah.`,
				'Status menjadi Dikirim, jadi pesanan bisa diselesaikan atau diretur.'
			]
		};
	},
	baseTargets: (params) => [{ table: 'sales_orders', id: params.orderId }],
	execute: async (db, params, context) => {
		const [order] = await db
			.select({
				id: salesOrders.id,
				number: salesOrders.number,
				status: salesOrders.status,
				totalIdr: salesOrders.totalIdr
			})
			.from(salesOrders)
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			)
			.for('update');
		if (!order) throw new ActionError('Pesanan tidak ditemukan');
		if (order.status !== 'diproses' && order.status !== 'ditahan')
			throw new ActionError(
				'Sisa pesanan hanya bisa dibatalkan saat berstatus Diproses atau Ditahan'
			);

		const lines = await db
			.select({ qty: salesOrderLines.qty, shippedQty: salesOrderLines.shippedQty })
			.from(salesOrderLines)
			.where(
				and(
					eq(salesOrderLines.workspaceId, context.workspaceId),
					eq(salesOrderLines.orderId, params.orderId)
				)
			)
			.for('update');
		if (!lines.some((line) => toMillis(line.shippedQty) > 0))
			throw new ActionError(
				'Belum ada barang terkirim. Batalkan seluruh pesanan lewat ubah status.'
			);

		await db
			.update(salesOrderLines)
			.set({ canceledQty: sql`${salesOrderLines.qty} - ${salesOrderLines.shippedQty}` })
			.where(
				and(
					eq(salesOrderLines.workspaceId, context.workspaceId),
					eq(salesOrderLines.orderId, params.orderId)
				)
			);
		const recomputed = await db.execute<{ total: string }>(sql`
			SELECT COALESCE(SUM(ROUND((qty - canceled_qty) * unit_price_idr)), 0)::text AS total
			FROM sales_order_lines
			WHERE workspace_id = ${context.workspaceId} AND order_id = ${params.orderId}
		`);
		const totalIdr = Number(recomputed.rows[0].total);
		await db
			.update(salesOrders)
			.set({
				status: 'dikirim',
				totalIdr,
				version: sql`${salesOrders.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			);

		return {
			entityType: 'sales_order',
			entityId: params.orderId,
			before: { status: order.status, totalIdr: order.totalIdr },
			after: { status: 'dikirim', totalIdr, number: order.number }
		};
	}
});

async function deductStockFefo(
	db: Database,
	context: ActionContext,
	productId: string,
	soLineId: string,
	needMillis: number,
	sourceKeyPrefix: string
) {
	const buckets = await db.execute<{
		location_id: string | null;
		batch: string | null;
		expires_on: string | null;
		qty: string;
	}>(sql`
		SELECT m.location_id, m.batch, m.expires_on::text AS expires_on, SUM(m.qty_delta)::text AS qty
		FROM stock_movements m
		LEFT JOIN stock_locations l ON l.workspace_id = m.workspace_id AND l.id = m.location_id
		WHERE m.workspace_id = ${context.workspaceId}
			AND m.product_id = ${productId}
			AND (m.location_id IS NULL OR l.sellable)
		GROUP BY m.location_id, m.batch, m.expires_on
		HAVING SUM(m.qty_delta) > 0
		ORDER BY m.expires_on ASC NULLS LAST, m.location_id ASC NULLS LAST, m.batch ASC NULLS LAST
	`);
	let remainingNeed = needMillis;
	const allocations: {
		locationId: string | null;
		batch: string | null;
		expiresOn: string | null;
		amount: number;
	}[] = [];

	for (const bucket of buckets.rows) {
		if (remainingNeed <= 0) break;
		const available = toMillis(bucket.qty);
		if (available <= 0) continue;
		const take = Math.min(available, remainingNeed);
		allocations.push({
			locationId: bucket.location_id,
			batch: bucket.batch,
			expiresOn: bucket.expires_on,
			amount: take
		});
		remainingNeed -= take;
	}
	if (remainingNeed > 0) throw new ActionError('Stok produk tidak mencukupi untuk dikirim');

	for (let index = 0; index < allocations.length; index++) {
		const alloc = allocations[index];
		await db.insert(stockMovements).values({
			workspaceId: context.workspaceId,
			productId,
			qtyDelta: `-${fromMillis(alloc.amount)}`,
			reason: 'penjualan',
			sourceKey: `${sourceKeyPrefix}:${index}`,
			soLineId,
			locationId: alloc.locationId,
			batch: alloc.batch,
			expiresOn: alloc.expiresOn,
			...provenance(context)
		});
	}
}

async function loadImportContext(db: Database, workspaceId: string, channel: string) {
	const activeProducts = await db
		.select({ id: products.id, sku: products.sku })
		.from(products)
		.where(and(eq(products.workspaceId, workspaceId), sql`${products.archivedAt} IS NULL`));
	const activeProductIds = new Set(activeProducts.map((p) => p.id));
	const skuToProductId = new Map<string, string>();
	for (const product of activeProducts) {
		if (product.sku) skuToProductId.set(product.sku.trim().toLowerCase(), product.id);
	}

	const listings = await db
		.select({ channelSku: channelListings.channelSku, productId: channelListings.productId })
		.from(channelListings)
		.where(and(eq(channelListings.workspaceId, workspaceId), eq(channelListings.channel, channel)));
	const listingToProductId = new Map(
		listings.map((row) => [row.channelSku.trim().toLowerCase(), row.productId])
	);

	const existingRows = await db
		.select({
			externalRef: salesOrders.externalRef,
			status: salesOrders.status,
			totalIdr: salesOrders.totalIdr
		})
		.from(salesOrders)
		.where(
			and(
				eq(salesOrders.workspaceId, workspaceId),
				eq(salesOrders.channel, channel),
				sql`${salesOrders.externalRef} IS NOT NULL`
			)
		);
	const existingOrders = new Map<string, { status: string; totalIdr: number }>();
	for (const row of existingRows) {
		const key = row.externalRef?.trim().toLowerCase();
		if (key) existingOrders.set(key, { status: row.status, totalIdr: row.totalIdr });
	}

	return {
		activeProductIds,
		skuToProductId,
		listingToProductId,
		existingOrders,
		existingExternalRefs: new Set(existingOrders.keys())
	};
}

type FinalRowState = {
	rowStatus: ClassifiedImportRow['rowStatus'] | 'diimpor';
	errorReason: string | null;
};

async function classifyBatch(
	db: Database,
	batch: { id: string; workspaceId: string; channel: string },
	options: { forUpdate: boolean; lockErrors: boolean }
) {
	const rowsQuery = db
		.select()
		.from(salesImportRows)
		.where(
			and(eq(salesImportRows.workspaceId, batch.workspaceId), eq(salesImportRows.batchId, batch.id))
		)
		.orderBy(salesImportRows.rowNo);
	const storedRows = options.forUpdate ? await rowsQuery.for('update') : await rowsQuery;
	const importContext = await loadImportContext(db, batch.workspaceId, batch.channel);
	const classified = classifyImportRows(
		storedRows.map((r) => ({
			rowNo: r.rowNo,
			externalRef: r.externalRef,
			orderedOn: r.orderedOn,
			buyerName: r.buyerName,
			buyerPhone: r.buyerPhone,
			buyerHandle: r.buyerHandle,
			skuRaw: r.skuRaw,
			productNameRaw: r.productNameRaw,
			productId: r.skuRaw ? null : r.productId,
			qty: r.qty,
			unitPriceIdr: r.unitPriceIdr,
			marketplaceStatus: r.marketplaceStatus,
			skipReason: r.rowStatus === 'dilewati' ? (r.errorReason ?? 'Dilewati') : null
		})),
		importContext
	);
	const rowByNo = new Map(storedRows.map((r) => [r.rowNo, r]));
	const finalStatusByNo = new Map<number, FinalRowState>(
		classified.rows.map((r) => [r.rowNo, { rowStatus: r.rowStatus, errorReason: r.errorReason }])
	);
	if (options.lockErrors) {
		for (const row of storedRows) {
			if (row.rowStatus === 'galat')
				finalStatusByNo.set(row.rowNo, { rowStatus: 'galat', errorReason: row.errorReason });
		}
	}
	const readyGroups = options.lockErrors
		? classified.groups.filter((group) =>
				group.rowNos.every((rowNo) => rowByNo.get(rowNo)?.rowStatus !== 'galat')
			)
		: classified.groups;
	return { storedRows, rowByNo, classified, finalStatusByNo, readyGroups, importContext };
}

const importRowInput = z
	.object({
		rowNo: z.number().int().min(1).max(MAX_IMPORT_ROWS),
		externalRef: z.string().max(200).nullable().optional(),
		orderedOn: z.string().max(32).nullable().optional(),
		buyerName: z.string().max(200).nullable().optional(),
		buyerPhone: z.string().max(64).nullable().optional(),
		buyerHandle: z.string().max(200).nullable().optional(),
		skuRaw: z.string().max(120).nullable().optional(),
		productNameRaw: z.string().max(200).nullable().optional(),
		productId: z.uuid().nullable().optional(),
		qty: z.string().max(40).nullable().optional(),
		unitPriceIdr: z.number().int().nullable().optional(),
		statusRaw: z.string().max(80).nullable().optional()
	})
	.strict();

const salesImportCreate = define({
	type: 'sales_import.create',
	risk: 'R1',
	userOnly: true,
	schema: z
		.object({
			channel: z.enum(importChannels),
			fileName: text(200),
			fileSha256: z.string().regex(/^[0-9a-f]{64}$/),
			skipStatuses: z.array(text(80)).max(30).default([]),
			rows: z
				.array(importRowInput)
				.min(1)
				.max(MAX_IMPORT_ROWS)
				.refine((rows) => new Set(rows.map((row) => row.rowNo)).size === rows.length)
		})
		.strict(),
	describe: (params) => ({
		summary: `Buat draf impor ${salesChannelLabels[params.channel]} (${params.fileName}): ${params.rows.length} baris`,
		impacts: ['Menyimpan draf impor untuk ditinjau. Belum membuat pesanan dan belum mengubah stok.']
	}),
	execute: async (db, params, context) => {
		const importContext = await loadImportContext(db, context.workspaceId, params.channel);
		const skipStatuses = new Set(params.skipStatuses.map((status) => status.toLowerCase()));
		const classified = classifyImportRows(
			params.rows.map(({ statusRaw, ...row }) => {
				const status = statusRaw?.trim() ?? '';
				return {
					...row,
					marketplaceStatus: status || null,
					skipReason: skipStatuses.has(status.toLowerCase())
						? `Dilewati: status marketplace "${status}"`
						: null
				};
			}),
			importContext
		);

		const [batch] = await db
			.insert(salesImportBatches)
			.values({
				workspaceId: context.workspaceId,
				channel: params.channel,
				fileName: params.fileName,
				fileSha256: params.fileSha256,
				status: 'draf',
				totalRows: classified.summary.total,
				validRows: classified.summary.valid,
				skippedRows: classified.summary.skipped,
				errorRows: classified.summary.error,
				importedOrders: 0,
				...provenance(context)
			})
			.onConflictDoNothing()
			.returning({ id: salesImportBatches.id });
		if (!batch)
			throw new ActionError(
				'Berkas identik sudah pernah diunggah untuk kanal ini. Batalkan draf lama dulu jika ingin mengunggah ulang.'
			);

		await db.insert(salesImportRows).values(
			classified.rows.map((row) => ({
				workspaceId: context.workspaceId,
				batchId: batch.id,
				rowNo: row.rowNo,
				externalRef: row.externalRef,
				orderedOn: row.orderedOn,
				buyerName: row.buyerName,
				buyerPhone: row.buyerPhone,
				buyerHandle: row.buyerHandle,
				buyerCensored: row.buyerCensored,
				skuRaw: row.skuRaw,
				productNameRaw: row.productNameRaw,
				productId: row.productId,
				qty: row.qty,
				unitPriceIdr: row.unitPriceIdr,
				marketplaceStatus: row.marketplaceStatus,
				rowStatus: row.rowStatus,
				errorReason: row.errorReason
			}))
		);

		return {
			entityType: 'sales_import_batch',
			entityId: batch.id,
			before: null,
			after: {
				channel: params.channel,
				fileName: params.fileName,
				status: 'draf',
				...classified.summary
			}
		};
	}
});

const salesImportCancel = define({
	type: 'sales_import.cancel',
	risk: 'R1',
	schema: z.object({ batchId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [batch] = await db
			.select({ fileName: salesImportBatches.fileName })
			.from(salesImportBatches)
			.where(eq(salesImportBatches.id, params.batchId));
		return {
			summary: `Batalkan draf impor ${batch?.fileName ?? 'laporan'}`,
			impacts: ['Menandai draf impor dibatalkan agar berkas bisa diunggah ulang bila perlu.']
		};
	},
	baseTargets: (params) => [{ table: 'sales_import_batches', id: params.batchId }],
	execute: async (db, params, context) => {
		const [batch] = await db
			.select({ id: salesImportBatches.id, status: salesImportBatches.status })
			.from(salesImportBatches)
			.where(
				and(
					eq(salesImportBatches.workspaceId, context.workspaceId),
					eq(salesImportBatches.id, params.batchId)
				)
			)
			.for('update');
		if (!batch) throw new ActionError('Batch impor tidak ditemukan');
		if (batch.status !== 'draf')
			throw new ActionError('Hanya batch berstatus Draf yang bisa dibatalkan');

		await db
			.update(salesImportBatches)
			.set({
				status: 'dibatalkan',
				version: sql`${salesImportBatches.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(salesImportBatches.workspaceId, context.workspaceId),
					eq(salesImportBatches.id, params.batchId)
				)
			);

		return {
			entityType: 'sales_import_batch',
			entityId: params.batchId,
			before: { status: 'draf' },
			after: { status: 'dibatalkan' }
		};
	}
});

async function describeImportMappings(
	db: Database,
	batch: { id: string; workspaceId: string; channel: string }
) {
	const { classified, readyGroups, importContext } = await classifyBatch(db, batch, {
		forUpdate: false,
		lockErrors: true
	});
	const readyNos = new Set(readyGroups.flatMap((group) => group.rowNos));
	const pairs = new Map<string, { sku: string; productId: string }>();
	for (const row of classified.rows) {
		if (row.rowStatus !== 'siap' || !readyNos.has(row.rowNo) || !row.skuRaw || !row.productId)
			continue;
		pairs.set(`${row.skuRaw.toLowerCase()}|${row.productId}`, {
			sku: row.skuRaw,
			productId: row.productId
		});
	}
	if (pairs.size === 0) return [];
	const named = await db
		.select({ id: products.id, name: products.name, sku: products.sku })
		.from(products)
		.where(inArray(products.id, [...new Set([...pairs.values()].map((pair) => pair.productId))]));
	const byId = new Map(named.map((row) => [row.id, row]));
	const lines = [...pairs.values()].map((pair) => {
		const product = byId.get(pair.productId);
		const viaListing =
			importContext.listingToProductId.get(pair.sku.toLowerCase()) === pair.productId;
		return `SKU kanal "${pair.sku}" → ${product?.name ?? 'produk'}${product?.sku ? ` (${product.sku})` : ''}${viaListing ? ' lewat pemetaan kanal' : ''}`;
	});
	return [
		`Pemetaan SKU yang dipakai (${lines.length}):`,
		...lines.slice(0, 5),
		...(lines.length > 5 ? [`+${lines.length - 5} pemetaan lainnya`] : [])
	];
}

const salesImportCommit = define({
	type: 'sales_import.commit',
	risk: 'R2',
	schema: z
		.object({
			batchId: z.uuid(),
			mode: z.enum(importCommitModes).default('menunggu')
		})
		.strict(),
	describe: async (params, db) => {
		const [batch] = await db
			.select({
				id: salesImportBatches.id,
				workspaceId: salesImportBatches.workspaceId,
				channel: salesImportBatches.channel,
				fileName: salesImportBatches.fileName,
				validRows: salesImportBatches.validRows
			})
			.from(salesImportBatches)
			.where(eq(salesImportBatches.id, params.batchId));
		const mappingLines = batch ? await describeImportMappings(db, batch) : [];
		return {
			summary: `Komit impor ${batch?.fileName ?? 'laporan'} (${params.mode === 'terkirim_potong_stok' ? 'terkirim & potong stok' : 'pesanan menunggu'})`,
			impacts: [
				...(params.mode === 'terkirim_potong_stok'
					? [
							`Membuat pesanan dari ${batch?.validRows ?? 0} baris siap dengan status Dikirim.`,
							'Memotong stok produk secara otomatis (FEFO) dan membatalkan semua bila stok kurang.'
						]
					: [
							`Membuat pesanan dari ${batch?.validRows ?? 0} baris siap dengan status Menunggu.`,
							'Tidak memotong stok saat komit.'
						]),
				...mappingLines
			]
		};
	},
	resolveBaseTargets: async (params, db) => {
		const targets: BaseTarget[] = [{ table: 'sales_import_batches', id: params.batchId }];
		const [batch] = await db
			.select({
				id: salesImportBatches.id,
				workspaceId: salesImportBatches.workspaceId,
				channel: salesImportBatches.channel
			})
			.from(salesImportBatches)
			.where(eq(salesImportBatches.id, params.batchId));
		if (!batch) return targets;

		const { classified, readyGroups } = await classifyBatch(db, batch, {
			forUpdate: false,
			lockErrors: true
		});
		const readyNos = new Set(readyGroups.flatMap((group) => group.rowNos));
		const readyRows = classified.rows.filter(
			(row) => row.rowStatus === 'siap' && readyNos.has(row.rowNo)
		);

		if (params.mode === 'terkirim_potong_stok') {
			const productIds = [
				...new Set(readyGroups.flatMap((group) => group.lines.map((line) => line.productId)))
			].sort();
			for (const id of productIds) targets.push({ table: 'products', id });
		}

		const groups = new Map<string, { censored: boolean; handle: string | null }>();
		for (const row of readyRows) {
			const key = row.externalRef?.trim().toLowerCase();
			if (!key) continue;
			const state = groups.get(key) ?? { censored: false, handle: null };
			if (row.buyerCensored) state.censored = true;
			if (!state.handle && row.buyerHandle) state.handle = row.buyerHandle;
			groups.set(key, state);
		}
		const handles = [
			...new Set(
				[...groups.values()]
					.filter((g) => !g.censored && g.handle)
					.map((g) => normalizeChannelHandle(g.handle!))
					.filter(Boolean)
			)
		];

		if (handles.length > 0) {
			const matched = await db
				.select({
					id: contactIdentities.id,
					contactId: contacts.id
				})
				.from(contactIdentities)
				.innerJoin(
					contacts,
					and(
						eq(contacts.workspaceId, contactIdentities.workspaceId),
						eq(contacts.id, contactIdentities.contactId),
						sql`${contacts.archivedAt} IS NULL`
					)
				)
				.where(
					and(
						eq(contactIdentities.channel, batch.channel),
						eq(contactIdentities.verified, true),
						inArray(sql`lower(${contactIdentities.handle})`, handles)
					)
				);
			const identityIds = [...new Set(matched.map((m) => m.id))].sort();
			const contactIds = [...new Set(matched.map((m) => m.contactId))].sort();
			for (const id of identityIds) targets.push({ table: 'contact_identities', id });
			for (const id of contactIds) targets.push({ table: 'contacts', id });
		}

		return targets;
	},
	execute: async (db, params, context) => {
		const [batch] = await db
			.select({
				id: salesImportBatches.id,
				channel: salesImportBatches.channel,
				status: salesImportBatches.status
			})
			.from(salesImportBatches)
			.where(
				and(
					eq(salesImportBatches.workspaceId, context.workspaceId),
					eq(salesImportBatches.id, params.batchId)
				)
			)
			.for('update');
		if (!batch) throw new ActionError('Batch impor tidak ditemukan');
		if (batch.status !== 'draf')
			throw new ActionError('Batch impor sudah diproses atau dibatalkan');

		const { rowByNo, finalStatusByNo, readyGroups } = await classifyBatch(
			db,
			{ id: batch.id, workspaceId: context.workspaceId, channel: batch.channel },
			{ forUpdate: true, lockErrors: true }
		);

		const affectedProductIds = new Set<string>();
		if (params.mode === 'terkirim_potong_stok') {
			for (const group of readyGroups) {
				for (const line of group.lines) affectedProductIds.add(line.productId);
			}
			const sortedProductIds = [...affectedProductIds].sort();
			if (sortedProductIds.length > 0) {
				const locked = await db
					.select({ id: products.id, archivedAt: products.archivedAt })
					.from(products)
					.where(
						and(
							eq(products.workspaceId, context.workspaceId),
							inArray(products.id, sortedProductIds)
						)
					)
					.orderBy(products.id)
					.for('update');
				if (locked.length !== sortedProductIds.length || locked.some((p) => p.archivedAt))
					throw new ActionError('Ada produk pada impor yang tidak ditemukan atau sudah diarsipkan');
			}
		}

		await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`so:${context.workspaceId}`}))`);
		const nextRes = await db.execute<{ seq: number }>(sql`
			SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM sales_orders WHERE workspace_id = ${context.workspaceId}
		`);
		let nextSeq = Number(nextRes.rows[0].seq);
		let importedOrders = 0;
		const orderStatus = params.mode === 'terkirim_potong_stok' ? 'dikirim' : 'menunggu';
		const prov = provenance(context);

		const verifiedIdentities = await db
			.select({
				handle: contactIdentities.handle,
				contactId: contacts.id
			})
			.from(contactIdentities)
			.innerJoin(
				contacts,
				and(
					eq(contacts.workspaceId, contactIdentities.workspaceId),
					eq(contacts.id, contactIdentities.contactId),
					sql`${contacts.archivedAt} IS NULL`
				)
			)
			.where(
				and(
					eq(contactIdentities.workspaceId, context.workspaceId),
					eq(contactIdentities.channel, batch.channel),
					eq(contactIdentities.verified, true)
				)
			);
		const identityToContactId = new Map(
			verifiedIdentities.map((row) => [normalizeChannelHandle(row.handle), row.contactId])
		);

		for (const group of readyGroups) {
			const totalIdr = await orderTotal(db, group.lines);
			const orderNumber = `SO-${String(nextSeq).padStart(4, '0')}`;
			const matchedContactId =
				!group.buyerCensored && group.buyerHandle
					? (identityToContactId.get(normalizeChannelHandle(group.buyerHandle)) ?? null)
					: null;
			const inserted = await db.execute<{ id: string }>(sql`
				INSERT INTO sales_orders (
					workspace_id, seq, number, channel, external_ref, contact_id,
					buyer_name, buyer_phone, buyer_handle, buyer_handle_kind, buyer_censored,
					status, total_idr, ordered_on, import_batch_id,
					created_by_type, created_by_id, created_by_proposal_id
				) VALUES (
					${context.workspaceId},
					${nextSeq},
					${orderNumber},
					${batch.channel},
					${group.externalRef},
					${matchedContactId},
					${group.buyerName},
					${group.buyerPhone},
					${group.buyerHandle},
					${group.buyerHandle ? batch.channel : null},
					${group.buyerCensored},
					${orderStatus},
					${totalIdr},
					COALESCE(${group.orderedOn}::date, workspace_today()),
					${batch.id},
					${prov.createdByType},
					${prov.createdById},
					${prov.createdByProposalId}
				)
				ON CONFLICT (workspace_id, channel, lower(external_ref))
				WHERE external_ref IS NOT NULL AND status <> 'dibatalkan'
				DO NOTHING
				RETURNING id
			`);

			if (!inserted.rows[0]) {
				for (const rowNo of group.rowNos) {
					finalStatusByNo.set(rowNo, { rowStatus: 'duplikat', errorReason: 'Pesanan sudah ada' });
				}
				continue;
			}

			const orderId = inserted.rows[0].id;
			nextSeq += 1;
			importedOrders += 1;

			for (const line of group.lines) {
				const [soLine] = await db
					.insert(salesOrderLines)
					.values({
						workspaceId: context.workspaceId,
						orderId,
						productId: line.productId,
						qty: line.qty,
						unitPriceIdr: line.unitPriceIdr,
						shippedQty: params.mode === 'terkirim_potong_stok' ? line.qty : '0'
					})
					.returning({ id: salesOrderLines.id });

				if (params.mode === 'terkirim_potong_stok') {
					await deductStockFefo(
						db,
						context,
						line.productId,
						soLine.id,
						toMillis(line.qty),
						`import:${batch.id}:${soLine.id}`
					);
				}
			}

			for (const rowNo of group.rowNos) {
				finalStatusByNo.set(rowNo, { rowStatus: 'diimpor', errorReason: null });
			}
		}

		for (const [rowNo, finalState] of finalStatusByNo) {
			const original = rowByNo.get(rowNo)!;
			if (
				original.rowStatus !== finalState.rowStatus ||
				original.errorReason !== finalState.errorReason
			) {
				await db
					.update(salesImportRows)
					.set({ rowStatus: finalState.rowStatus, errorReason: finalState.errorReason })
					.where(
						and(
							eq(salesImportRows.workspaceId, context.workspaceId),
							eq(salesImportRows.id, original.id)
						)
					);
			}
		}

		if (
			params.mode === 'terkirim_potong_stok' &&
			importedOrders > 0 &&
			affectedProductIds.size > 0
		) {
			await db
				.update(products)
				.set({ version: sql`${products.version} + 1`, updatedAt: sql`now()` })
				.where(
					and(
						eq(products.workspaceId, context.workspaceId),
						inArray(products.id, [...affectedProductIds])
					)
				);
		}

		const statuses = [...finalStatusByNo.values()];
		const validRows = statuses.filter((s) => s.rowStatus === 'diimpor').length;
		const skippedRows = statuses.filter((s) =>
			['duplikat', 'berubah', 'dilewati'].includes(s.rowStatus)
		).length;
		const errorRows = statuses.filter((s) => s.rowStatus === 'galat').length;

		await db
			.update(salesImportBatches)
			.set({
				status: 'selesai',
				commitMode: params.mode,
				validRows,
				skippedRows,
				errorRows,
				importedOrders,
				version: sql`${salesImportBatches.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(salesImportBatches.workspaceId, context.workspaceId),
					eq(salesImportBatches.id, params.batchId)
				)
			);

		return {
			entityType: 'sales_import_batch',
			entityId: params.batchId,
			before: { status: 'draf' },
			after: {
				status: 'selesai',
				mode: params.mode,
				importedOrders,
				validRows,
				skippedRows,
				errorRows
			}
		};
	}
});

const salesImportReclassify = define({
	type: 'sales_import.reclassify',
	risk: 'R1',
	schema: z.object({ batchId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [batch] = await db
			.select({ fileName: salesImportBatches.fileName })
			.from(salesImportBatches)
			.where(eq(salesImportBatches.id, params.batchId));
		return {
			summary: `Hitung ulang draf impor ${batch?.fileName ?? 'laporan'}`,
			impacts: [
				'Mencocokkan ulang SKU, duplikat, dan status baris draf dengan pemetaan SKU serta pesanan terbaru.',
				'Tidak membuat pesanan dan tidak mengubah stok.'
			]
		};
	},
	baseTargets: (params) => [{ table: 'sales_import_batches', id: params.batchId }],
	execute: async (db, params, context) => {
		const [batch] = await db
			.select({
				id: salesImportBatches.id,
				channel: salesImportBatches.channel,
				status: salesImportBatches.status
			})
			.from(salesImportBatches)
			.where(
				and(
					eq(salesImportBatches.workspaceId, context.workspaceId),
					eq(salesImportBatches.id, params.batchId)
				)
			)
			.for('update');
		if (!batch) throw new ActionError('Batch impor tidak ditemukan');
		if (batch.status !== 'draf')
			throw new ActionError('Hanya batch berstatus Draf yang bisa dihitung ulang');

		const { classified, rowByNo } = await classifyBatch(
			db,
			{ id: batch.id, workspaceId: context.workspaceId, channel: batch.channel },
			{ forUpdate: true, lockErrors: false }
		);
		let changed = 0;
		for (const row of classified.rows) {
			const stored = rowByNo.get(row.rowNo)!;
			if (
				stored.rowStatus === row.rowStatus &&
				stored.errorReason === row.errorReason &&
				stored.productId === row.productId
			)
				continue;
			changed += 1;
			await db
				.update(salesImportRows)
				.set({
					rowStatus: row.rowStatus,
					errorReason: row.errorReason,
					productId: row.productId
				})
				.where(
					and(
						eq(salesImportRows.workspaceId, context.workspaceId),
						eq(salesImportRows.id, stored.id)
					)
				);
		}
		await db
			.update(salesImportBatches)
			.set({
				validRows: classified.summary.valid,
				skippedRows: classified.summary.skipped,
				errorRows: classified.summary.error,
				version: sql`${salesImportBatches.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(salesImportBatches.workspaceId, context.workspaceId),
					eq(salesImportBatches.id, params.batchId)
				)
			);
		return {
			entityType: 'sales_import_batch',
			entityId: params.batchId,
			before: null,
			after: { changedRows: changed, ...classified.summary }
		};
	}
});

const channelListingMapping = z
	.object({
		channel: z.enum(importChannels),
		channelSku: text(120),
		productId: z.uuid()
	})
	.strict();

const channelListingMap = define({
	type: 'channel_listing.map',
	risk: 'R2',
	schema: z
		.object({
			mappings: z
				.array(channelListingMapping)
				.min(1)
				.max(50)
				.refine(
					(rows) =>
						new Set(rows.map((row) => `${row.channel}|${row.channelSku.toLowerCase()}`)).size ===
						rows.length
				)
		})
		.strict(),
	describe: async (params, db) => {
		const named = await db
			.select({ id: products.id, name: products.name, sku: products.sku })
			.from(products)
			.where(
				inArray(
					products.id,
					params.mappings.map((row) => row.productId)
				)
			);
		const byId = new Map(named.map((row) => [row.id, row]));
		const lines = params.mappings.map((row) => {
			const product = byId.get(row.productId);
			return `${salesChannelLabels[row.channel]} "${row.channelSku}" → ${product?.name ?? 'produk'}${product?.sku ? ` (${product.sku})` : ''}`;
		});
		return {
			summary: `Petakan ${params.mappings.length} SKU kanal ke produk`,
			impacts: [
				...lines.slice(0, 5),
				...(lines.length > 5 ? [`+${lines.length - 5} pemetaan lainnya`] : []),
				'Impor penjualan berikutnya memakai pemetaan ini. Stok dan pesanan yang sudah ada tidak berubah.',
				'Pemetaan yang salah bisa dilepas lewat Lepas pemetaan.'
			]
		};
	},
	resolveBaseTargets: (params) =>
		Promise.resolve(
			[...new Set(params.mappings.map((row) => row.productId))]
				.sort()
				.map((id) => ({ table: 'products' as const, id }))
		),
	execute: async (db, params, context) => {
		const productIds = [...new Set(params.mappings.map((row) => row.productId))];
		const active = await db
			.select({ id: products.id })
			.from(products)
			.where(
				and(
					eq(products.workspaceId, context.workspaceId),
					inArray(products.id, productIds),
					sql`${products.archivedAt} IS NULL`
				)
			);
		if (active.length !== productIds.length)
			throw new ActionError('Ada produk yang tidak ditemukan atau sudah diarsipkan');

		const prov = provenance(context);
		const created: string[] = [];
		for (const row of params.mappings) {
			const [inserted] = await db
				.insert(channelListings)
				.values({
					workspaceId: context.workspaceId,
					productId: row.productId,
					channel: row.channel,
					channelSku: row.channelSku,
					...prov
				})
				.onConflictDoNothing()
				.returning({ id: channelListings.id });
			if (!inserted)
				throw new ActionError(
					`SKU kanal ${salesChannelLabels[row.channel]} "${row.channelSku}" sudah dipetakan. Lepas pemetaan lama dulu.`
				);
			created.push(inserted.id);
		}
		return {
			entityType: 'channel_listing',
			entityId: created[0],
			before: null,
			after: { mapped: created.length, listingIds: created }
		};
	}
});

const channelListingUnmap = define({
	type: 'channel_listing.unmap',
	risk: 'R2',
	schema: z.object({ listingId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [row] = await db
			.select({
				channel: channelListings.channel,
				channelSku: channelListings.channelSku,
				productName: products.name
			})
			.from(channelListings)
			.innerJoin(products, eq(products.id, channelListings.productId))
			.where(eq(channelListings.id, params.listingId));
		return {
			summary: row
				? `Lepas pemetaan ${salesChannelLabels[row.channel as keyof typeof salesChannelLabels] ?? row.channel} "${row.channelSku}"`
				: 'Lepas pemetaan SKU kanal',
			impacts: [
				row ? `SKU kanal ini tidak lagi menunjuk ke ${row.productName}.` : 'Pemetaan dilepas.',
				'Pesanan yang sudah dibuat tidak berubah. Impor berikutnya dengan SKU ini perlu dipetakan ulang.'
			]
		};
	},
	baseTargets: (params) => [{ table: 'channel_listings', id: params.listingId }],
	execute: async (db, params, context) => {
		const [row] = await db
			.select({
				id: channelListings.id,
				channel: channelListings.channel,
				channelSku: channelListings.channelSku,
				productId: channelListings.productId
			})
			.from(channelListings)
			.where(
				and(
					eq(channelListings.workspaceId, context.workspaceId),
					eq(channelListings.id, params.listingId)
				)
			)
			.for('update');
		if (!row) throw new ActionError('Pemetaan tidak ditemukan');
		await db
			.delete(channelListings)
			.where(
				and(
					eq(channelListings.workspaceId, context.workspaceId),
					eq(channelListings.id, params.listingId)
				)
			);
		return {
			entityType: 'channel_listing',
			entityId: params.listingId,
			before: { channel: row.channel, channelSku: row.channelSku, productId: row.productId },
			after: null
		};
	}
});

const contactIdentityLink = define({
	type: 'contact_identity.link',
	risk: 'R1',
	schema: z
		.object({
			contactId: z.uuid(),
			channel: z.enum(salesChannels),
			handle: text(120)
		})
		.strict(),
	describe: async (params, db) => {
		const [contact] = await db
			.select({ name: contacts.name })
			.from(contacts)
			.where(eq(contacts.id, params.contactId));
		return {
			summary: `Tautkan identitas ${salesChannelLabels[params.channel]} (${maskTail(normalizeChannelHandle(params.handle))}) ke ${contact?.name ?? 'kontak'}`,
			impacts: ['Impor laporan berikutnya dengan handle ini akan otomatis tertaut ke kontak.']
		};
	},
	baseTargets: (params) => [{ table: 'contacts', id: params.contactId }],
	execute: async (db, params, context) => {
		const handle = normalizeChannelValue(params.channel, params.handle);
		if (!handle || handle.length > 120) throw new ActionError('Handle kanal wajib diisi');
		if (params.channel === 'whatsapp' && !isValidChannelValue('whatsapp', handle))
			throw new ActionError('Nomor WhatsApp harus berformat +62...');
		if (hasCensoredBuyer({ buyerHandle: handle }))
			throw new ActionError('Handle tersensor tidak boleh ditautkan ke kontak');

		const [contact] = await db
			.select({ id: contacts.id, archivedAt: contacts.archivedAt })
			.from(contacts)
			.where(and(eq(contacts.workspaceId, context.workspaceId), eq(contacts.id, params.contactId)))
			.for('update');
		if (!contact || contact.archivedAt)
			throw new ActionError('Kontak tidak ditemukan atau sudah diarsipkan');

		const prov = provenance(context);
		const inserted = await db.execute<{ id: string }>(sql`
			INSERT INTO contact_identities (
				workspace_id, contact_id, channel, handle, verified,
				created_by_type, created_by_id, created_by_proposal_id
			) VALUES (
				${context.workspaceId},
				${params.contactId},
				${params.channel},
				${handle},
				true,
				${prov.createdByType},
				${prov.createdById},
				${prov.createdByProposalId}
			)
			ON CONFLICT DO NOTHING
			RETURNING id
		`);
		const row = inserted.rows[0];
		if (!row) throw new ActionError('Handle pada kanal ini sudah ditautkan ke kontak');

		return {
			entityType: 'contact_identity',
			entityId: row.id,
			before: null,
			after: {
				contactId: params.contactId,
				channel: params.channel,
				handle,
				verified: true
			}
		};
	}
});

const contactIdentityUnlink = define({
	type: 'contact_identity.unlink',
	risk: 'R1',
	schema: z.object({ identityId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [row] = await db
			.select({ channel: contactIdentities.channel, handle: contactIdentities.handle })
			.from(contactIdentities)
			.where(eq(contactIdentities.id, params.identityId));
		const channelLabel = row
			? (salesChannelLabels[row.channel as keyof typeof salesChannelLabels] ?? row.channel)
			: '';
		return {
			summary: `Lepas tautan identitas ${row ? `${channelLabel} (${maskTail(row.handle)})` : 'kanal'}`,
			impacts: ['Impor laporan berikutnya tidak lagi menautkan handle ini ke kontak tersebut.']
		};
	},
	baseTargets: (params) => [{ table: 'contact_identities', id: params.identityId }],
	execute: async (db, params, context) => {
		const [existing] = await db
			.select({
				id: contactIdentities.id,
				contactId: contactIdentities.contactId,
				channel: contactIdentities.channel,
				handle: contactIdentities.handle,
				isPrimary: contactIdentities.isPrimary
			})
			.from(contactIdentities)
			.where(
				and(
					eq(contactIdentities.workspaceId, context.workspaceId),
					eq(contactIdentities.id, params.identityId)
				)
			)
			.for('update');
		if (!existing || !existing.contactId) throw new ActionError('Identitas kanal tidak ditemukan');
		if (existing.isPrimary)
			throw new ActionError('Kanal utama diubah lewat data kontak, bukan dari halaman identitas');

		await db
			.delete(contactIdentities)
			.where(
				and(
					eq(contactIdentities.workspaceId, context.workspaceId),
					eq(contactIdentities.id, params.identityId)
				)
			);

		return {
			entityType: 'contact_identity',
			entityId: params.identityId,
			before: {
				contactId: existing.contactId,
				channel: existing.channel,
				handle: existing.handle
			},
			after: null
		};
	}
});

export const salesActions: ActionDefinition[] = [
	salesOrderCreate,
	salesOrderSetStatus,
	salesOrderShip,
	salesOrderReturn,
	salesOrderCancelRemaining,
	salesImportCreate,
	salesImportCancel,
	salesImportCommit,
	salesImportReclassify,
	contactIdentityLink,
	contactIdentityUnlink,
	channelListingMap,
	channelListingUnmap
];
