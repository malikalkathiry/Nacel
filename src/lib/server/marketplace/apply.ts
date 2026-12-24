import { and, eq, inArray, sql } from 'drizzle-orm';
import type pg from 'pg';
import { withWorkspaceAsSystem } from '../db/context.js';
import { marketplaceItems, marketplaceShops, products, salesOrders } from '../db/schema.js';
import { submitProposal, type GatewayContext } from '../gateway/service.js';
import { ActionError, type GatewayOutcome } from '../gateway/types.js';
import type { ApplyInput, ApplyResult } from './types.js';

const cancellable = ['menunggu', 'diproses', 'ditahan'];

function entityIdOf(outcome: GatewayOutcome) {
	if (outcome.kind === 'executed')
		return (outcome.proposal.result as { entityId: string }).entityId;
	if (outcome.kind === 'rejected') throw new ActionError(outcome.message);
	if (outcome.kind === 'failed') throw new ActionError(outcome.proposal.error ?? 'Aksi gagal');
	throw new ActionError('Aksi belum dieksekusi');
}

export function applyMarketplaceOrder(pool: pg.Pool, input: ApplyInput): Promise<ApplyResult> {
	return withWorkspaceAsSystem(pool, input.workspaceId, async (db): Promise<ApplyResult> => {
		const context: GatewayContext = { workspaceId: input.workspaceId, actor: { type: 'system' } };
		const [shop] = await db
			.select()
			.from(marketplaceShops)
			.where(
				and(
					eq(marketplaceShops.workspaceId, input.workspaceId),
					eq(marketplaceShops.id, input.shopId)
				)
			);
		if (!shop) throw new ActionError('Toko tidak ditemukan');
		const order = input.order;
		const externalOrderId = order?.externalOrderId ?? input.externalOrderId;
		const [existing] = externalOrderId
			? await db
					.select({ id: salesOrders.id, status: salesOrders.status })
					.from(salesOrders)
					.where(
						and(
							eq(salesOrders.workspaceId, input.workspaceId),
							eq(salesOrders.channel, shop.provider),
							sql`lower(${salesOrders.externalRef}) = lower(${externalOrderId})`
						)
					)
			: [];

		if (!order) {
			if (input.trackingNumber && !existing) {
				return { status: 'tunda', orderId: null, note: 'Resi datang sebelum pesanannya tercatat' };
			}
			if (input.trackingNumber && existing) {
				entityIdOf(
					await submitProposal(db, context, {
						actionType: 'marketplace_order.sync',
						idempotencyKey: `mp:sync:${input.eventId}`,
						params: {
							orderId: existing.id,
							shopId: shop.id,
							eventId: input.eventId,
							rawStatus: 'resi',
							courier: null,
							trackingNumber: input.trackingNumber.slice(0, 120),
							shipped: false,
							items: []
						}
					})
				);
				return { status: 'selesai', orderId: existing.id, note: null };
			}
			return {
				status: 'diabaikan',
				orderId: null,
				note:
					shop.mode === 'simulasi'
						? 'Toko masih simulasi: detail pesanan tidak bisa diambil tanpa token toko'
						: 'Pesanan tidak ditemukan di marketplace'
			};
		}

		const mapped = await db
			.select()
			.from(marketplaceItems)
			.where(
				and(
					eq(marketplaceItems.workspaceId, input.workspaceId),
					eq(marketplaceItems.shopId, shop.id),
					inArray(
						marketplaceItems.externalItemId,
						order.lines.map((line) => line.externalItemId)
					)
				)
			);
		const skus = order.lines.flatMap((line) => (line.sku ? [line.sku.toLowerCase()] : []));
		const bySku = skus.length
			? await db
					.select({ id: products.id, sku: products.sku })
					.from(products)
					.where(
						and(
							eq(products.workspaceId, input.workspaceId),
							sql`lower(${products.sku}) IN ${skus}`,
							sql`${products.archivedAt} IS NULL`
						)
					)
			: [];
		const resolved = order.lines.map((line) => ({
			line,
			productId:
				mapped.find(
					(item) =>
						item.externalItemId === line.externalItemId &&
						item.externalModelId === line.externalModelId
				)?.productId ??
				bySku.find((product) => product.sku?.toLowerCase() === line.sku?.toLowerCase())?.id ??
				null
		}));

		let orderId = existing?.id ?? null;
		if (!orderId) {
			if (order.phase === 'belum_bayar') {
				return { status: 'diabaikan', orderId: null, note: 'Pesanan belum dibayar' };
			}
			if (order.phase === 'batal' || order.phase === 'retur') {
				return {
					status: 'diabaikan',
					orderId: null,
					note: 'Pesanan batal atau retur sebelum tercatat'
				};
			}
			const missing = resolved.filter((row) => !row.productId);
			if (missing.length > 0) {
				return {
					status: 'butuh_pemetaan',
					orderId: null,
					note: `SKU tidak dikenal: ${missing.map((row) => row.line.sku ?? row.line.name).join(', ')}`
				};
			}
			const merged = new Map<string, { qty: number; amount: number }>();
			for (const row of resolved) {
				const current = merged.get(row.productId!) ?? { qty: 0, amount: 0 };
				current.qty += row.line.qty;
				current.amount += row.line.qty * row.line.unitPriceIdr;
				merged.set(row.productId!, current);
			}
			orderId = entityIdOf(
				await submitProposal(db, context, {
					actionType: 'sales_order.create',
					idempotencyKey: `mp:${shop.provider}:${shop.externalShopId}:${order.externalOrderId}`,
					params: {
						channel: shop.provider,
						externalRef: order.externalOrderId,
						buyerName: order.buyerName.slice(0, 120),
						...(order.buyerPhone ? { buyerPhone: order.buyerPhone.slice(0, 32) } : {}),
						orderedOn: order.orderedAt.slice(0, 10),
						note: `Dari ${shop.name}`.slice(0, 500),
						lines: [...merged].map(([productId, value]) => ({
							productId,
							qty: String(value.qty),
							unitPriceIdr: Math.round(value.amount / value.qty)
						}))
					}
				})
			);
		}

		entityIdOf(
			await submitProposal(db, context, {
				actionType: 'marketplace_order.sync',
				idempotencyKey: `mp:sync:${input.eventId}`,
				params: {
					orderId,
					shopId: shop.id,
					eventId: input.eventId,
					rawStatus: order.rawStatus.slice(0, 60),
					courier: order.courier?.slice(0, 120) ?? null,
					trackingNumber: input.trackingNumber?.slice(0, 120) ?? null,
					shipped: order.phase === 'dikirim',
					items: resolved.flatMap((row) =>
						row.productId
							? [
									{
										productId: row.productId,
										externalItemId: row.line.externalItemId,
										externalModelId: row.line.externalModelId
									}
								]
							: []
					)
				}
			})
		);

		if (order.phase !== 'batal') return { status: 'selesai', orderId, note: null };
		const [current] = await db
			.select({ status: salesOrders.status })
			.from(salesOrders)
			.where(and(eq(salesOrders.workspaceId, input.workspaceId), eq(salesOrders.id, orderId)));
		if (!current || current.status === 'dibatalkan')
			return { status: 'selesai', orderId, note: null };
		if (!cancellable.includes(current.status)) {
			return {
				status: 'selesai',
				orderId,
				note: 'Dibatalkan di marketplace tetapi pesanan sudah dikirim; tangani lewat retur'
			};
		}
		await submitProposal(db, context, {
			actionType: 'sales_order.set_status',
			idempotencyKey: `mp:cancel:${orderId}`,
			params: { orderId, status: 'dibatalkan' }
		});
		return { status: 'selesai', orderId, note: 'Pembatalan dari marketplace menunggu persetujuan' };
	});
}
