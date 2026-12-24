import { json } from '@sveltejs/kit';
import { config } from '#lib/server/config.js';
import { getPool } from '#lib/server/db/index.js';
import { receiveWebhook } from '#lib/server/marketplace/inbox.js';
import { marketplaceProviders, type MarketplaceProvider } from '#lib/server/marketplace/types.js';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, params, url }) => {
	if (!(marketplaceProviders as readonly string[]).includes(params.provider)) {
		return json({ ok: false, error: 'Marketplace tidak dikenal' }, { status: 404 });
	}
	const result = await receiveWebhook({
		pool: getPool(),
		env: config.marketplaceEnv,
		provider: params.provider as MarketplaceProvider,
		pathname: url.pathname,
		authorization: request.headers.get('authorization'),
		rawBody: await request.text()
	});
	return json({ ok: result.status === 200, message: result.message }, { status: result.status });
};
