import type pg from 'pg';
import { createShopeeAdapter } from './shopee.ts';
import { createSimulationAdapter } from './simulation.ts';
import { createTikTokAdapter } from './tiktok.ts';
import {
	MarketplaceApiError,
	type Adapter,
	type ApplyInput,
	type ApplyResult,
	type EventKind,
	type MarketplaceProvider,
	type PartnerEnv,
	type ShopContext,
	type ShopCredentials,
	type Transport
} from './types.ts';

export const maxAttempts = 8;
const leaseMinutes = 10;
const batchSize = 20;

export const backoffSeconds = (attempts: number) => Math.min(30 * 2 ** attempts, 6 * 3600);

export type RunnerDeps = {
	pool: pg.Pool;
	env: PartnerEnv;
	readShopCredentials: (workspaceId: string, shopId: string) => Promise<ShopCredentials | null>;
	simulationTransport: (provider: MarketplaceProvider) => Transport;
	realTransport: Transport;
	apply: (input: ApplyInput) => Promise<ApplyResult>;
	now: () => number;
};

type ShopRow = {
	id: string;
	provider: MarketplaceProvider;
	external_shop_id: string;
	mode: string;
	last_polled_at: Date | null;
};

type Runtime = { adapter: Adapter; ctx: ShopContext; simulated: boolean };

export const fetchTransport: Transport = async (request) => {
	const res = await fetch(request.url, {
		method: request.method,
		headers: request.headers,
		body: request.body,
		signal: AbortSignal.timeout(15_000)
	});
	return { status: res.status, json: await res.json().catch(() => null) };
};

async function inWorkspace<T>(
	pool: pg.Pool,
	workspaceId: string,
	work: (client: pg.PoolClient) => Promise<T>
) {
	const client = await pool.connect();
	try {
		await client.query('BEGIN');
		await client.query("SELECT set_config('app.workspace_id', $1, true)", [workspaceId]);
		const result = await work(client);
		await client.query('COMMIT');
		return result;
	} catch (error) {
		await client.query('ROLLBACK').catch(() => undefined);
		throw error;
	} finally {
		client.release();
	}
}

export function partnerAdapter(provider: MarketplaceProvider, env: PartnerEnv): Adapter {
	if (provider === 'shopee') {
		if (!env.SHOPEE_PARTNER_ID || !env.SHOPEE_PARTNER_KEY) {
			throw new MarketplaceApiError('Kredensial partner Shopee belum diisi di server', false);
		}
		return createShopeeAdapter({
			partnerId: env.SHOPEE_PARTNER_ID,
			partnerKey: env.SHOPEE_PARTNER_KEY
		});
	}
	if (!env.TIKTOK_APP_KEY || !env.TIKTOK_APP_SECRET) {
		throw new MarketplaceApiError('Kredensial aplikasi TikTok Shop belum diisi di server', false);
	}
	return createTikTokAdapter({ appKey: env.TIKTOK_APP_KEY, appSecret: env.TIKTOK_APP_SECRET });
}

async function runtimeFor(deps: RunnerDeps, workspaceId: string, shop: ShopRow): Promise<Runtime> {
	if (shop.mode === 'simulasi') {
		return {
			adapter: createSimulationAdapter(shop.provider),
			simulated: true,
			ctx: {
				externalShopId: shop.external_shop_id,
				credentials: { accessToken: 'simulasi', refreshToken: null },
				transport: deps.simulationTransport(shop.provider),
				now: deps.now
			}
		};
	}
	const adapter = partnerAdapter(shop.provider, deps.env);
	const credentials = await deps.readShopCredentials(workspaceId, shop.id);
	if (!credentials) throw new MarketplaceApiError('Token toko belum tersimpan di brankas', false);
	return {
		adapter,
		simulated: false,
		ctx: {
			externalShopId: shop.external_shop_id,
			credentials,
			transport: deps.realTransport,
			now: deps.now
		}
	};
}

const describeError = (error: unknown) =>
	(error instanceof Error ? error.message : 'Galat tidak dikenal').slice(0, 300);

const isRetryable = (error: unknown) => !(error instanceof MarketplaceApiError) || error.retryable;

export async function pollShops(deps: RunnerDeps, workspaceId: string) {
	const shops = await inWorkspace(deps.pool, workspaceId, async (client) => {
		const { rows } = await client.query<ShopRow>(
			`SELECT id, provider, external_shop_id, mode, last_polled_at FROM marketplace_shops
			 WHERE mode = 'tersambung' AND (last_polled_at IS NULL OR last_polled_at < now() - interval '5 minutes')`
		);
		return rows;
	});
	let inserted = 0;
	for (const shop of shops) {
		try {
			const runtime = await runtimeFor(deps, workspaceId, shop);
			const since = shop.last_polled_at
				? Math.floor(shop.last_polled_at.getTime() / 1000) - 60
				: Math.floor(deps.now() / 1000) - 3600;
			const events = await runtime.adapter.listChangedOrders(runtime.ctx, since);
			await inWorkspace(deps.pool, workspaceId, async (client) => {
				for (const event of events) {
					const { rowCount } = await client.query(
						`INSERT INTO marketplace_events (workspace_id, shop_id, event_key, source, kind, external_order_id, payload)
						 VALUES ($1, $2, $3, 'polling', $4, $5, $6)
						 ON CONFLICT (workspace_id, shop_id, event_key) DO NOTHING`,
						[workspaceId, shop.id, event.eventKey, event.kind, event.externalOrderId, event]
					);
					inserted += rowCount ?? 0;
				}
				await client.query(
					'UPDATE marketplace_shops SET last_polled_at = now() WHERE workspace_id = $1 AND id = $2',
					[workspaceId, shop.id]
				);
			});
		} catch (error) {
			console.error('marketplace poll', shop.id, describeError(error));
		}
	}
	return inserted;
}

type EventRow = ShopRow & {
	event_id: string;
	kind: EventKind;
	source: string;
	external_order_id: string | null;
	payload: unknown;
	attempts: number;
};

export async function processEvents(deps: RunnerDeps, workspaceId: string) {
	const due = await inWorkspace(deps.pool, workspaceId, async (client) => {
		const { rows } = await client.query<EventRow>(
			`SELECT e.id AS event_id, e.kind, e.source, e.external_order_id, e.payload, e.attempts,
			        s.id, s.provider, s.external_shop_id, s.mode, s.last_polled_at
			 FROM marketplace_events e
			 JOIN marketplace_shops s ON s.workspace_id = e.workspace_id AND s.id = e.shop_id
			 WHERE e.status = 'menunggu' AND e.next_attempt_at <= now()
			 ORDER BY e.received_at LIMIT $1`,
			[batchSize]
		);
		return rows;
	});
	const counts = { selesai: 0, butuh_pemetaan: 0, diabaikan: 0, ulang: 0, gagal: 0 };
	for (const row of due) {
		try {
			const runtime = await runtimeFor(deps, workspaceId, row);
			const parsed = row.source === 'webhook' ? runtime.adapter.parseWebhook(row.payload) : null;
			const trackingOnly = Boolean(parsed?.trackingNumber);
			const order =
				row.external_order_id && !trackingOnly
					? await runtime.adapter.fetchOrder(runtime.ctx, row.external_order_id)
					: null;
			const result = await deps.apply({
				workspaceId,
				shopId: row.id,
				eventId: row.event_id,
				externalOrderId: row.external_order_id,
				kind: row.kind,
				trackingNumber: parsed?.trackingNumber ?? order?.trackingNumber ?? null,
				order
			});
			if (result.status === 'tunda') throw new MarketplaceApiError(result.note ?? 'Menunggu', true);
			await inWorkspace(deps.pool, workspaceId, (client) =>
				client.query(
					`UPDATE marketplace_events SET status = $3, order_id = $4, last_error = $5, processed_at = now()
					 WHERE workspace_id = $1 AND id = $2`,
					[
						workspaceId,
						row.event_id,
						result.status,
						result.orderId,
						result.note?.slice(0, 300) ?? null
					]
				)
			);
			counts[result.status] += 1;
		} catch (error) {
			const attempts = row.attempts + 1;
			const final = !isRetryable(error) || attempts >= maxAttempts;
			await inWorkspace(deps.pool, workspaceId, (client) =>
				client.query(
					`UPDATE marketplace_events
					 SET status = $3, attempts = $4, last_error = $5,
					     next_attempt_at = now() + make_interval(secs => $6)
					 WHERE workspace_id = $1 AND id = $2`,
					[
						workspaceId,
						row.event_id,
						final ? 'gagal' : 'menunggu',
						attempts,
						describeError(error),
						backoffSeconds(attempts)
					]
				)
			);
			counts[final ? 'gagal' : 'ulang'] += 1;
		}
	}
	return counts;
}

type JobRow = ShopRow & {
	job_id: string;
	product_id: string;
	kind: 'stok' | 'harga';
	attempts: number;
};

export async function processSyncJobs(deps: RunnerDeps, workspaceId: string) {
	const due = await inWorkspace(deps.pool, workspaceId, async (client) => {
		await client.query(
			`UPDATE marketplace_sync_jobs SET status = 'menunggu'
			 WHERE status = 'berjalan' AND started_at < now() - make_interval(mins => $1)`,
			[leaseMinutes]
		);
		const { rows } = await client.query<JobRow>(
			`SELECT j.id AS job_id, j.product_id, j.kind, j.attempts,
			        s.id, s.provider, s.external_shop_id, s.mode, s.last_polled_at
			 FROM marketplace_sync_jobs j
			 JOIN marketplace_shops s ON s.workspace_id = j.workspace_id AND s.id = j.shop_id
			 WHERE j.status = 'menunggu' AND j.next_attempt_at <= now()
			 ORDER BY j.created_at LIMIT $1`,
			[batchSize]
		);
		return rows;
	});
	const counts = { selesai: 0, disimulasikan: 0, ulang: 0, gagal: 0 };
	for (const job of due) {
		const claimed = await inWorkspace(deps.pool, workspaceId, async (client) => {
			const { rowCount } = await client.query(
				`UPDATE marketplace_sync_jobs SET status = 'berjalan', started_at = now()
				 WHERE workspace_id = $1 AND id = $2 AND status = 'menunggu'`,
				[workspaceId, job.job_id]
			);
			return rowCount === 1;
		});
		if (!claimed) continue;
		try {
			const { value, items } = await inWorkspace(deps.pool, workspaceId, async (client) => {
				const mapped = await client.query<{ external_item_id: string; external_model_id: string }>(
					`SELECT external_item_id, external_model_id FROM marketplace_items
					 WHERE workspace_id = $1 AND shop_id = $2 AND product_id = $3`,
					[workspaceId, job.id, job.product_id]
				);
				const amount =
					job.kind === 'stok'
						? await client.query<{ value: string }>(
								`SELECT COALESCE(SUM(qty_delta), 0)::text AS value FROM stock_movements
								 WHERE workspace_id = $1 AND product_id = $2`,
								[workspaceId, job.product_id]
							)
						: await client.query<{ value: string | null }>(
								'SELECT sell_price_idr::text AS value FROM products WHERE workspace_id = $1 AND id = $2',
								[workspaceId, job.product_id]
							);
				return { value: amount.rows[0]?.value ?? null, items: mapped.rows };
			});
			if (items.length === 0) {
				throw new MarketplaceApiError('Produk belum dipetakan ke item marketplace', false);
			}
			if (value === null) throw new MarketplaceApiError('Produk belum punya harga jual', false);
			const runtime = await runtimeFor(deps, workspaceId, job);
			for (const item of items) {
				const target = {
					externalItemId: item.external_item_id,
					externalModelId: item.external_model_id
				};
				if (job.kind === 'stok') {
					await runtime.adapter.pushStock(runtime.ctx, {
						...target,
						quantity: Math.max(0, Math.floor(Number(value)))
					});
				} else {
					await runtime.adapter.pushPrice(runtime.ctx, { ...target, priceIdr: Number(value) });
				}
			}
			const status = runtime.simulated ? 'disimulasikan' : 'selesai';
			await inWorkspace(deps.pool, workspaceId, (client) =>
				client.query(
					`UPDATE marketplace_sync_jobs SET status = $3, sent_value = $4, last_error = NULL, finished_at = now()
					 WHERE workspace_id = $1 AND id = $2`,
					[workspaceId, job.job_id, status, value]
				)
			);
			counts[status] += 1;
		} catch (error) {
			const attempts = job.attempts + 1;
			const final = !isRetryable(error) || attempts >= maxAttempts;
			await inWorkspace(deps.pool, workspaceId, (client) =>
				client.query(
					`UPDATE marketplace_sync_jobs
					 SET status = $3, attempts = $4, last_error = $5, finished_at = CASE WHEN $3 = 'gagal' THEN now() END,
					     next_attempt_at = now() + make_interval(secs => $6)
					 WHERE workspace_id = $1 AND id = $2`,
					[
						workspaceId,
						job.job_id,
						final ? 'gagal' : 'menunggu',
						attempts,
						describeError(error),
						backoffSeconds(attempts)
					]
				)
			);
			counts[final ? 'gagal' : 'ulang'] += 1;
		}
	}
	return counts;
}

export async function runMarketplacePass(deps: RunnerDeps, workspaceId: string) {
	const polled = await pollShops(deps, workspaceId);
	const events = await processEvents(deps, workspaceId);
	const jobs = await processSyncJobs(deps, workspaceId);
	return { polled, events, jobs };
}
