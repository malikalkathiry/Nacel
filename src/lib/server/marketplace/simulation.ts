import { createShopeeAdapter } from './shopee.ts';
import { createTikTokAdapter } from './tiktok.ts';
import { shopeeStockUpdateOk } from './fixtures/shopee.ts';
import { tiktokOk } from './fixtures/tiktok.ts';
import type { Adapter, MarketplaceProvider, Transport, TransportRequest } from './types.ts';

export type SimulationSeed = {
	orders?: Record<string, unknown>;
	changed?: { id: string; status: string }[];
};

export type SimulationTransport = { transport: Transport; calls: TransportRequest[] };

export function createSimulationTransport(
	provider: MarketplaceProvider,
	seed: SimulationSeed = {}
): SimulationTransport {
	const calls: TransportRequest[] = [];
	const respond = (request: TransportRequest) => {
		calls.push(request);
		const url = new URL(request.url);
		if (provider === 'shopee') {
			if (url.pathname.endsWith('/order/get_order_detail')) {
				const orderSn = url.searchParams.get('order_sn_list') ?? '';
				return {
					status: 200,
					json: seed.orders?.[orderSn] ?? { error: '', response: { order_list: [] } }
				};
			}
			if (url.pathname.endsWith('/order/get_order_list')) {
				return {
					status: 200,
					json: {
						error: '',
						response: {
							order_list: (seed.changed ?? []).map((order) => ({
								order_sn: order.id,
								order_status: order.status
							})),
							more: false
						}
					}
				};
			}
			return { status: 200, json: shopeeStockUpdateOk };
		}
		if (url.pathname.endsWith('/orders/search')) {
			return { status: 200, json: { code: 0, data: { orders: seed.changed ?? [] } } };
		}
		if (url.pathname.endsWith('/orders')) {
			const id = url.searchParams.get('ids') ?? '';
			return { status: 200, json: seed.orders?.[id] ?? { code: 0, data: { orders: [] } } };
		}
		return { status: 200, json: tiktokOk };
	};
	const transport: Transport = (request) => Promise.resolve(respond(request));
	return { transport, calls };
}

export function createSimulationAdapter(provider: MarketplaceProvider): Adapter {
	return provider === 'shopee'
		? createShopeeAdapter({ partnerId: '0', partnerKey: 'simulasi' })
		: createTikTokAdapter({ appKey: 'simulasi', appSecret: 'simulasi' });
}
