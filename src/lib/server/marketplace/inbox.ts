import type pg from 'pg';
import { withWorkspaceAsSystem } from '../db/context.js';
import { marketplaceEvents } from '../db/schema.js';
import { partnerAdapter } from './runner.ts';
import { MarketplaceApiError, type MarketplaceProvider, type PartnerEnv } from './types.ts';

export type WebhookResult = { status: 200 | 400 | 401 | 503; message: string; stored?: boolean };

export async function receiveWebhook(input: {
	pool: pg.Pool;
	env: PartnerEnv;
	provider: MarketplaceProvider;
	pathname: string;
	authorization: string | null;
	rawBody: string;
}): Promise<WebhookResult> {
	const origin = input.env.MARKETPLACE_PUBLIC_ORIGIN?.replace(/\/$/, '');
	if (!origin) return { status: 503, message: 'Alamat publik webhook belum diisi di server' };
	let adapter;
	try {
		adapter = partnerAdapter(input.provider, input.env);
	} catch (error) {
		if (error instanceof MarketplaceApiError) return { status: 503, message: error.message };
		throw error;
	}
	if (
		!adapter.verifyWebhook({
			url: `${origin}${input.pathname}`,
			authorization: input.authorization,
			rawBody: input.rawBody
		})
	) {
		return { status: 401, message: 'Tanda tangan tidak sah' };
	}
	let body: unknown;
	try {
		body = JSON.parse(input.rawBody);
	} catch {
		return { status: 400, message: 'Isi bukan JSON' };
	}
	const event = adapter.parseWebhook(body);
	if (!event) return { status: 200, message: 'Kejadian diabaikan' };
	const { rows } = await input.pool.query<{ shop_id: string; workspace_id: string }>(
		'SELECT shop_id, workspace_id FROM resolve_marketplace_shop($1, $2)',
		[input.provider, event.externalShopId]
	);
	const shop = rows[0];
	if (!shop) return { status: 200, message: 'Toko tidak dikenal' };
	const inserted = await withWorkspaceAsSystem(input.pool, shop.workspace_id, (db) =>
		db
			.insert(marketplaceEvents)
			.values({
				workspaceId: shop.workspace_id,
				shopId: shop.shop_id,
				eventKey: event.eventKey,
				source: 'webhook',
				kind: event.kind,
				externalOrderId: event.externalOrderId,
				payload: body as Record<string, unknown>
			})
			.onConflictDoNothing()
			.returning({ id: marketplaceEvents.id })
	);
	return { status: 200, message: 'Diterima', stored: inserted.length > 0 };
}
