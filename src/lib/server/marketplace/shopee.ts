import { z } from 'zod';
import { safeEqual, shopeeApiSign, shopeePushSign } from './signing.ts';
import {
	MarketplaceApiError,
	type Adapter,
	type NormalizedOrder,
	type OrderPhase,
	type ShopContext,
	type WebhookEvent
} from './types.ts';

export const shopeeHost = 'https://partner.shopeemobile.com';
const retryableErrors = new Set(['error_server', 'error_busy', 'error_too_many_request']);

const phases: Record<string, OrderPhase> = {
	UNPAID: 'belum_bayar',
	PENDING: 'belum_bayar',
	READY_TO_SHIP: 'aktif',
	PROCESSED: 'aktif',
	RETRY_SHIP: 'aktif',
	SHIPPED: 'dikirim',
	TO_CONFIRM_RECEIVE: 'dikirim',
	COMPLETED: 'selesai',
	IN_CANCEL: 'batal',
	CANCELLED: 'batal',
	TO_RETURN: 'retur'
};

const id = z.union([z.number(), z.string()]).transform(String);

const push = z
	.object({
		code: z.number(),
		shop_id: id,
		timestamp: z.number().optional(),
		data: z
			.object({
				ordersn: z.string().optional(),
				status: z.string().optional(),
				update_time: z.number().optional(),
				package_number: z.string().optional(),
				tracking_no: z.string().optional()
			})
			.passthrough()
	})
	.passthrough();

const orderDetail = z
	.object({
		order_sn: z.string(),
		order_status: z.string(),
		total_amount: z.number().optional(),
		create_time: z.number(),
		buyer_username: z.string().optional(),
		cancel_reason: z.string().optional(),
		shipping_carrier: z.string().optional(),
		recipient_address: z
			.object({ name: z.string().optional(), phone: z.string().optional() })
			.passthrough()
			.optional(),
		package_list: z
			.array(z.object({ shipping_carrier: z.string().optional() }).passthrough())
			.optional(),
		item_list: z.array(
			z
				.object({
					item_id: id,
					model_id: id,
					item_name: z.string().optional(),
					item_sku: z.string().optional(),
					model_sku: z.string().optional(),
					model_quantity_purchased: z.number(),
					model_discounted_price: z.number()
				})
				.passthrough()
		)
	})
	.passthrough();

const orderList = z.object({
	order_list: z.array(z.object({ order_sn: z.string(), order_status: z.string() }).passthrough()),
	more: z.boolean().optional(),
	next_cursor: z.string().optional()
});

const stockResult = z
	.object({ failure_list: z.array(z.object({ failed_reason: z.string().optional() })).optional() })
	.passthrough();

const clean = (value: string | undefined) => {
	const trimmed = value?.trim();
	return trimmed && trimmed !== '-' ? trimmed : null;
};

export function createShopeeAdapter(partner: {
	partnerId: string;
	partnerKey: string;
	host?: string;
}): Adapter {
	const host = partner.host ?? shopeeHost;

	async function call(
		ctx: ShopContext,
		method: 'GET' | 'POST',
		path: string,
		query: Record<string, string> = {},
		body?: unknown
	): Promise<unknown> {
		const timestamp = Math.floor(ctx.now() / 1000);
		const sign = shopeeApiSign({
			partnerId: partner.partnerId,
			partnerKey: partner.partnerKey,
			path,
			timestamp,
			accessToken: ctx.credentials.accessToken,
			shopId: ctx.externalShopId
		});
		const params = new URLSearchParams({
			partner_id: partner.partnerId,
			timestamp: String(timestamp),
			access_token: ctx.credentials.accessToken,
			shop_id: ctx.externalShopId,
			sign,
			...query
		});
		const res = await ctx.transport({
			method,
			url: `${host}${path}?${params}`,
			headers: { 'content-type': 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body)
		});
		if (res.status >= 500 || res.status === 429) {
			throw new MarketplaceApiError(`Shopee menjawab ${res.status}`, true);
		}
		const json = (res.json ?? {}) as { error?: string; message?: string; response?: unknown };
		if (json.error) {
			throw new MarketplaceApiError(
				`Shopee: ${json.error} ${json.message ?? ''}`.trim().slice(0, 280),
				retryableErrors.has(json.error)
			);
		}
		return json.response ?? {};
	}

	function eventFor(
		order: { order_sn: string; order_status: string },
		externalShopId: string,
		keySuffix: string
	): WebhookEvent {
		const phase = phases[order.order_status];
		return {
			eventKey: `shopee:${keySuffix}`,
			kind: phase === 'batal' ? 'pembatalan' : phase === 'retur' ? 'pengembalian' : 'pesanan',
			externalShopId,
			externalOrderId: order.order_sn,
			rawStatus: order.order_status,
			trackingNumber: null
		};
	}

	return {
		provider: 'shopee',
		verifyWebhook: ({ url, authorization, rawBody }) =>
			Boolean(authorization) &&
			safeEqual(authorization!, shopeePushSign(url, rawBody, partner.partnerKey)),
		parseWebhook: (body) => {
			const parsed = push.safeParse(body);
			if (!parsed.success) return null;
			const { code, shop_id, timestamp, data } = parsed.data;
			if (code === 3 && data.ordersn && data.status) {
				const at = data.update_time ?? timestamp ?? 0;
				return eventFor(
					{ order_sn: data.ordersn, order_status: data.status },
					shop_id,
					`3:${data.ordersn}:${data.status}:${at}`
				);
			}
			if (code === 4 && data.ordersn && data.tracking_no) {
				return {
					eventKey: `shopee:4:${data.ordersn}:${data.package_number ?? ''}:${data.tracking_no}`,
					kind: 'resi',
					externalShopId: shop_id,
					externalOrderId: data.ordersn,
					rawStatus: null,
					trackingNumber: data.tracking_no
				};
			}
			return null;
		},
		fetchOrder: async (ctx, externalOrderId) => {
			const response = await call(ctx, 'GET', '/api/v2/order/get_order_detail', {
				order_sn_list: externalOrderId,
				response_optional_fields:
					'buyer_username,recipient_address,item_list,package_list,cancel_reason,total_amount,shipping_carrier'
			});
			const found = z.object({ order_list: z.array(orderDetail) }).parse(response).order_list[0];
			if (!found) return null;
			const order: NormalizedOrder = {
				externalOrderId: found.order_sn,
				rawStatus: found.order_status,
				phase: phases[found.order_status] ?? 'belum_bayar',
				buyerName:
					clean(found.recipient_address?.name) ?? clean(found.buyer_username) ?? 'Pembeli Shopee',
				buyerPhone: clean(found.recipient_address?.phone),
				orderedAt: new Date(found.create_time * 1000).toISOString(),
				totalIdr: Math.round(found.total_amount ?? 0),
				courier: clean(found.shipping_carrier) ?? clean(found.package_list?.[0]?.shipping_carrier),
				trackingNumber: null,
				cancelReason: clean(found.cancel_reason),
				lines: found.item_list.map((line) => ({
					externalItemId: line.item_id,
					externalModelId: line.model_id,
					sku: clean(line.model_sku) ?? clean(line.item_sku),
					name: clean(line.item_name) ?? 'Barang Shopee',
					qty: line.model_quantity_purchased,
					unitPriceIdr: Math.round(line.model_discounted_price)
				}))
			};
			return order;
		},
		listChangedOrders: async (ctx, sinceEpochSeconds) => {
			const events: WebhookEvent[] = [];
			let cursor = '';
			for (let page = 0; page < 5; page += 1) {
				const response = orderList.parse(
					await call(ctx, 'GET', '/api/v2/order/get_order_list', {
						time_range_field: 'update_time',
						time_from: String(sinceEpochSeconds),
						time_to: String(Math.floor(ctx.now() / 1000)),
						page_size: '50',
						cursor
					})
				);
				for (const order of response.order_list) {
					events.push({
						...eventFor(order, ctx.externalShopId, `poll:${order.order_sn}:${order.order_status}`)
					});
				}
				if (!response.more || !response.next_cursor) break;
				cursor = response.next_cursor;
			}
			return events;
		},
		pushStock: async (ctx, target) => {
			const result = stockResult.parse(
				await call(
					ctx,
					'POST',
					'/api/v2/product/update_stock',
					{},
					{
						item_id: Number(target.externalItemId),
						stock_list: [
							{
								model_id: Number(target.externalModelId),
								seller_stock: [{ stock: target.quantity }]
							}
						]
					}
				)
			);
			const failed = result.failure_list?.[0];
			if (failed)
				throw new MarketplaceApiError(`Shopee menolak stok: ${failed.failed_reason ?? ''}`, false);
		},
		pushPrice: async (ctx, target) => {
			const result = stockResult.parse(
				await call(
					ctx,
					'POST',
					'/api/v2/product/update_price',
					{},
					{
						item_id: Number(target.externalItemId),
						price_list: [
							{ model_id: Number(target.externalModelId), original_price: target.priceIdr }
						]
					}
				)
			);
			const failed = result.failure_list?.[0];
			if (failed)
				throw new MarketplaceApiError(`Shopee menolak harga: ${failed.failed_reason ?? ''}`, false);
		}
	};
}
