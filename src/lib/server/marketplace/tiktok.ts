import { z } from 'zod';
import { safeEqual, tiktokApiSign, tiktokWebhookSign } from './signing.ts';
import {
	MarketplaceApiError,
	type Adapter,
	type NormalizedOrderLine,
	type OrderPhase,
	type ShopContext,
	type WebhookEvent
} from './types.ts';

export const tiktokHost = 'https://open-api.tiktokglobalshop.com';

const phases: Record<string, OrderPhase> = {
	UNPAID: 'belum_bayar',
	ON_HOLD: 'aktif',
	AWAITING_SHIPMENT: 'aktif',
	PARTIALLY_SHIPPING: 'aktif',
	AWAITING_COLLECTION: 'aktif',
	IN_TRANSIT: 'dikirim',
	DELIVERED: 'dikirim',
	COMPLETED: 'selesai',
	CANCELLED: 'batal'
};

const id = z.union([z.number(), z.string()]).transform(String);

const push = z
	.object({
		type: z.number(),
		shop_id: id,
		timestamp: z.number().optional(),
		tts_notification_id: z.string().optional(),
		data: z
			.object({
				order_id: id.optional(),
				order_status: z.string().optional(),
				update_time: z.number().optional(),
				tracking_number: z.string().optional()
			})
			.passthrough()
	})
	.passthrough();

const order = z
	.object({
		id,
		status: z.string(),
		create_time: z.number(),
		cancel_reason: z.string().optional(),
		tracking_number: z.string().optional(),
		shipping_provider: z.string().optional(),
		payment: z.object({ total_amount: z.union([z.number(), z.string()]).optional() }).optional(),
		recipient_address: z
			.object({ name: z.string().optional(), phone_number: z.string().optional() })
			.passthrough()
			.optional(),
		line_items: z.array(
			z
				.object({
					product_id: id,
					sku_id: id,
					seller_sku: z.string().optional(),
					product_name: z.string().optional(),
					sale_price: z.union([z.number(), z.string()])
				})
				.passthrough()
		)
	})
	.passthrough();

const clean = (value: string | undefined) => value?.trim() || null;

export function createTikTokAdapter(partner: {
	appKey: string;
	appSecret: string;
	host?: string;
}): Adapter {
	const host = partner.host ?? tiktokHost;

	async function call(
		ctx: ShopContext,
		method: 'GET' | 'POST',
		path: string,
		query: Record<string, string> = {},
		body?: unknown
	): Promise<unknown> {
		const raw = body === undefined ? undefined : JSON.stringify(body);
		const params: Record<string, string> = {
			app_key: partner.appKey,
			timestamp: String(Math.floor(ctx.now() / 1000)),
			shop_cipher: ctx.credentials.shopCipher ?? ctx.externalShopId,
			...query
		};
		params.sign = tiktokApiSign({ appSecret: partner.appSecret, path, query: params, body: raw });
		const res = await ctx.transport({
			method,
			url: `${host}${path}?${new URLSearchParams(params)}`,
			headers: {
				'content-type': 'application/json',
				'x-tts-access-token': ctx.credentials.accessToken
			},
			body: raw
		});
		if (res.status >= 500 || res.status === 429) {
			throw new MarketplaceApiError(`TikTok Shop menjawab ${res.status}`, true);
		}
		const json = (res.json ?? {}) as { code?: number; message?: string; data?: unknown };
		if (json.code !== undefined && json.code !== 0) {
			throw new MarketplaceApiError(
				`TikTok Shop: ${json.code} ${json.message ?? ''}`.trim().slice(0, 280),
				false
			);
		}
		return json.data ?? {};
	}

	const eventFor = (
		orderId: string,
		status: string,
		externalShopId: string,
		key: string
	): WebhookEvent => ({
		eventKey: `tiktok:${key}`,
		kind: phases[status] === 'batal' ? 'pembatalan' : 'pesanan',
		externalShopId,
		externalOrderId: orderId,
		rawStatus: status,
		trackingNumber: null
	});

	return {
		provider: 'tiktok_shop',
		verifyWebhook: ({ authorization, rawBody }) =>
			Boolean(authorization) &&
			safeEqual(authorization!, tiktokWebhookSign(partner.appKey, rawBody, partner.appSecret)),
		parseWebhook: (body) => {
			const parsed = push.safeParse(body);
			if (!parsed.success) return null;
			const { type, shop_id, timestamp, tts_notification_id, data } = parsed.data;
			if (!data.order_id) return null;
			const key =
				tts_notification_id ??
				`${type}:${data.order_id}:${data.order_status ?? ''}:${data.update_time ?? timestamp ?? 0}`;
			if (data.tracking_number) {
				return {
					eventKey: `tiktok:${key}`,
					kind: 'resi',
					externalShopId: shop_id,
					externalOrderId: data.order_id,
					rawStatus: data.order_status ?? null,
					trackingNumber: data.tracking_number
				};
			}
			if (!data.order_status) return null;
			return eventFor(data.order_id, data.order_status, shop_id, key);
		},
		fetchOrder: async (ctx, externalOrderId) => {
			const data = await call(ctx, 'GET', '/order/202309/orders', { ids: externalOrderId });
			const found = z.object({ orders: z.array(order) }).parse(data).orders[0];
			if (!found) return null;
			const grouped = new Map<string, NormalizedOrderLine>();
			for (const line of found.line_items) {
				const existing = grouped.get(line.sku_id);
				if (existing) existing.qty += 1;
				else
					grouped.set(line.sku_id, {
						externalItemId: line.product_id,
						externalModelId: line.sku_id,
						sku: clean(line.seller_sku),
						name: clean(line.product_name) ?? 'Barang TikTok Shop',
						qty: 1,
						unitPriceIdr: Math.round(Number(line.sale_price))
					});
			}
			return {
				externalOrderId: found.id,
				rawStatus: found.status,
				phase: phases[found.status] ?? 'belum_bayar',
				buyerName: clean(found.recipient_address?.name) ?? 'Pembeli TikTok Shop',
				buyerPhone: clean(found.recipient_address?.phone_number),
				orderedAt: new Date(found.create_time * 1000).toISOString(),
				totalIdr: Math.round(Number(found.payment?.total_amount ?? 0)),
				courier: clean(found.shipping_provider),
				trackingNumber: clean(found.tracking_number),
				cancelReason: clean(found.cancel_reason),
				lines: [...grouped.values()]
			};
		},
		listChangedOrders: async (ctx, sinceEpochSeconds) => {
			const data = await call(
				ctx,
				'POST',
				'/order/202309/orders/search',
				{ page_size: '50' },
				{ update_time_ge: sinceEpochSeconds }
			);
			const found = z
				.object({ orders: z.array(z.object({ id, status: z.string() }).passthrough()).optional() })
				.parse(data).orders;
			return (found ?? []).map((item) =>
				eventFor(item.id, item.status, ctx.externalShopId, `poll:${item.id}:${item.status}`)
			);
		},
		pushStock: async (ctx, target) => {
			await call(
				ctx,
				'POST',
				`/product/202309/products/${encodeURIComponent(target.externalItemId)}/inventory/update`,
				{},
				{ skus: [{ id: target.externalModelId, inventory: [{ quantity: target.quantity }] }] }
			);
		},
		pushPrice: async (ctx, target) => {
			await call(
				ctx,
				'POST',
				`/product/202309/products/${encodeURIComponent(target.externalItemId)}/prices/update`,
				{},
				{
					skus: [
						{
							id: target.externalModelId,
							price: { amount: String(target.priceIdr), currency: 'IDR' }
						}
					]
				}
			);
		}
	};
}
