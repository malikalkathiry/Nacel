import { describe, expect, it } from 'vitest';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { decideAndExecute, submitProposal } from '../../src/lib/server/gateway/service.ts';
import type { GatewayContext } from '../../src/lib/server/gateway/service.ts';
import type { GatewayOutcome } from '../../src/lib/server/gateway/types.ts';
import { applyMarketplaceOrder } from '../../src/lib/server/marketplace/apply.ts';
import {
	shopeeOrderDetail,
	shopeeOrderStatusPush,
	shopeeTrackingPush
} from '../../src/lib/server/marketplace/fixtures/shopee.ts';
import { runTool } from '../../src/lib/server/agent/tools.ts';
import { actions } from '../../src/routes/(app)/koneksi/+page.server.ts';
import { receiveWebhook } from '../../src/lib/server/marketplace/inbox.ts';
import {
	backoffSeconds,
	runMarketplacePass,
	type RunnerDeps
} from '../../src/lib/server/marketplace/runner.ts';
import {
	shopeeApiSign,
	shopeePushSign,
	tiktokApiSign,
	tiktokWebhookSign
} from '../../src/lib/server/marketplace/signing.ts';
import { createSimulationTransport } from '../../src/lib/server/marketplace/simulation.ts';
import type { PartnerEnv } from '../../src/lib/server/marketplace/types.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();
const q = async <T>(text: string, params: unknown[] = []) =>
	(await database.admin.query(text, params)).rows as T[];
const origin = 'https://nacel.test';
const path = '/api/marketplace/webhook/shopee';
const env: PartnerEnv = {
	SHOPEE_PARTNER_ID: '1000',
	SHOPEE_PARTNER_KEY: 'test_partner_key',
	MARKETPLACE_PUBLIC_ORIGIN: origin
};
const shopId = 727720655;
const orderSn = '220810QSK8S7BX';

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const user = { type: 'user' as const, id: created.userId };
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const context: GatewayContext = { workspaceId: created.workspaceId, actor: user };
	const submit = (actionType: string, params: unknown, mode: 'direct' | 'propose' = 'direct') =>
		run((db) =>
			submitProposal(db, context, {
				actionType,
				params,
				idempotencyKey: crypto.randomUUID(),
				mode
			})
		);
	const idOf = (outcome: GatewayOutcome) => {
		if (outcome.kind !== 'executed') {
			throw new Error(`bukan executed: ${JSON.stringify(outcome)}`);
		}
		return (outcome.proposal.result as { entityId: string }).entityId;
	};
	const count = async (table: string, where = 'true') =>
		Number(
			(
				await q<{ count: string }>(
					`SELECT count(*) FROM ${table} WHERE workspace_id = $1 AND ${where}`,
					[created.workspaceId]
				)
			)[0].count
		);
	const post = (handler: (event: never) => unknown, fields: Record<string, string>) => {
		const form = new FormData();
		form.set('idempotencyKey', crypto.randomUUID());
		for (const [key, value] of Object.entries(fields)) form.set(key, value);
		return handler({
			request: new Request('http://localhost/koneksi', { method: 'POST', body: form }),
			locals: { session: created, withWorkspace: run }
		} as never) as Promise<{ done?: string; data?: { message?: string } }>;
	};
	return { ...created, user, run, context, submit, idOf, count, post };
}

const sign = (body: unknown) => {
	const rawBody = JSON.stringify(body);
	return {
		rawBody,
		authorization: shopeePushSign(`${origin}${path}`, rawBody, 'test_partner_key')
	};
};

const receive = (body: unknown, authorization?: string) => {
	const signed = sign(body);
	return receiveWebhook({
		pool: database.app,
		env,
		provider: 'shopee',
		pathname: path,
		authorization: authorization ?? signed.authorization,
		rawBody: signed.rawBody
	});
};

function runnerFor(seed: Parameters<typeof createSimulationTransport>[1]) {
	const simulation = createSimulationTransport('shopee', seed);
	const real = createSimulationTransport('shopee');
	const deps: RunnerDeps = {
		pool: database.worker,
		env,
		readShopCredentials: () => Promise.resolve({ accessToken: 'token-uji', refreshToken: null }),
		simulationTransport: () => simulation.transport,
		realTransport: real.transport,
		apply: (input) => applyMarketplaceOrder(database.app, input),
		now: () => Date.now()
	};
	return { deps, simulation, real };
}

const kaos = { itemId: 5001, modelId: 0, sku: 'KS-01', name: 'Kaos Sablon', qty: 2, price: 50_000 };

describe('tanda tangan marketplace sesuai rumus dokumen resmi', () => {
	it('menghitung HMAC-SHA256 heksadesimal untuk Shopee dan TikTok Shop', () => {
		expect(
			shopeeApiSign({
				partnerId: '1000',
				partnerKey: 'test_partner_key',
				path: '/api/v2/order/get_order_detail',
				timestamp: 1700000000,
				accessToken: 'tok123',
				shopId: '727720655'
			})
		).toBe('532061d88a3bf4e88c834df03556ff37cf6ab0c43a54ca3bdd095a50910e5f93');
		expect(shopeePushSign(`${origin}${path}`, '{"code":3}', 'test_partner_key')).toBe(
			'e94e22c334bf7ea87a177bd685f7880d6b5df40524329502d66615caf5c399db'
		);
		expect(
			tiktokApiSign({
				appSecret: 'sec',
				path: '/order/202309/orders',
				query: {
					app_key: 'k1',
					timestamp: '1700000000',
					shop_cipher: 'c1',
					sign: 'x',
					access_token: 'y'
				}
			})
		).toBe('8fc3b88c84c2078921731ca7508bf22aa2ce496d6b5e7f0a0f1452ac077b62e4');
		expect(tiktokWebhookSign('k1', '{"type":1}', 'sec')).toBe(
			'a6a17afcae6feb19df348223f6bd3fac85e000f5453b89f5d8645dafb670374b'
		);
	});

	it('memperlambat percobaan ulang secara eksponensial dengan batas enam jam', () => {
		expect(backoffSeconds(1)).toBe(60);
		expect(backoffSeconds(3)).toBe(240);
		expect(backoffSeconds(30)).toBe(6 * 3600);
	});
});

describe('adaptor marketplace dari webhook sampai resi', () => {
	it('mengubah push Shopee bertanda tangan menjadi pesanan, antrean stok, dan resi', async () => {
		const a = await tenant('mp-a');
		const productId = a.idOf(
			await a.submit('product.create', { name: 'Kaos Sablon', sku: 'KS-01', sellPriceIdr: 50000 })
		);
		a.idOf(await a.submit('stock.adjust', { productId, qtyDelta: '10', reason: 'penyesuaian' }));
		const shop = a.idOf(
			await a.submit('marketplace_shop.map', {
				provider: 'shopee',
				externalShopId: String(shopId),
				name: 'Toko Shopee Uji'
			})
		);
		const seed = {
			orders: {
				[orderSn]: shopeeOrderDetail({
					orderSn,
					status: 'READY_TO_SHIP',
					buyerName: 'Budi Uji',
					createTime: 1660123000,
					lines: [kaos]
				})
			}
		};
		const { deps, simulation } = runnerFor(seed);

		const bad = await receive(
			shopeeOrderStatusPush({ shopId, orderSn, status: 'READY_TO_SHIP', updateTime: 1660123127 }),
			'palsu'
		);
		expect(bad.status).toBe(401);
		expect(await a.count('marketplace_events')).toBe(0);

		const push = shopeeOrderStatusPush({
			shopId,
			orderSn,
			status: 'READY_TO_SHIP',
			updateTime: 1660123127
		});
		expect((await receive(push)).stored).toBe(true);
		expect((await receive(push)).stored).toBe(false);
		expect(await a.count('marketplace_events')).toBe(1);
		expect(
			(
				await receive(
					shopeeOrderStatusPush({ shopId: 1, orderSn, status: 'READY_TO_SHIP', updateTime: 1 })
				)
			).message
		).toBe('Toko tidak dikenal');

		await runMarketplacePass(deps, a.workspaceId);
		await runMarketplacePass(deps, a.workspaceId);
		const orders = await q<{
			id: string;
			total_idr: string;
		}>(
			`SELECT o.id, o.channel, o.external_ref, o.buyer_name, o.total_idr, o.marketplace_status, o.marketplace_shop_id,
			        (SELECT count(*) FROM sales_order_lines l WHERE l.order_id = o.id) AS lines
			 FROM sales_orders o WHERE o.workspace_id = $1`,
			[a.workspaceId]
		);
		expect(orders).toHaveLength(1);
		expect(orders[0]).toMatchObject({
			channel: 'shopee',
			external_ref: orderSn,
			buyer_name: 'Budi Uji',
			marketplace_status: 'READY_TO_SHIP',
			marketplace_shop_id: shop
		});
		expect(Number(orders[0].total_idr)).toBe(100_000);
		expect(await a.count('marketplace_items', "source = 'pesanan'")).toBe(1);
		expect(await a.count('marketplace_events', "status = 'selesai'")).toBe(1);
		const orderId = orders[0].id;

		a.idOf(
			await a.submit('marketplace_shop.set_sync', {
				shopId: shop,
				syncStock: true,
				syncPrice: false
			})
		);
		a.idOf(await a.submit('stock.adjust', { productId, qtyDelta: '5', reason: 'penyesuaian' }));
		a.idOf(await a.submit('stock.adjust', { productId, qtyDelta: '1', reason: 'penyesuaian' }));
		expect(await a.count('marketplace_sync_jobs', "status = 'menunggu'")).toBe(1);
		await runMarketplacePass(deps, a.workspaceId);
		const job = await q<{ status: string; sent_value: string }>(
			`SELECT status, sent_value FROM marketplace_sync_jobs WHERE workspace_id = $1`,
			[a.workspaceId]
		);
		expect(job).toHaveLength(1);
		expect(job[0].status).toBe('disimulasikan');
		expect(Number(job[0].sent_value)).toBe(16);
		const stockCall = simulation.calls.find((call) => call.url.includes('/product/update_stock'));
		expect(JSON.parse(stockCall!.body!)).toMatchObject({
			item_id: 5001,
			stock_list: [{ model_id: 0, seller_stock: [{ stock: 16 }] }]
		});

		const tracking = shopeeTrackingPush({
			shopId,
			orderSn,
			packageNumber: 'OFG113701539238152',
			trackingNo: 'SPXID0123456789',
			timestamp: 1660123500
		});
		expect((await receive(tracking)).stored).toBe(true);
		expect((await receive(tracking)).stored).toBe(false);
		await runMarketplacePass(deps, a.workspaceId);
		const shipped = await q<{ tracking_number: string; shipped_at: Date | null }>(
			'SELECT tracking_number, shipped_at FROM sales_orders WHERE workspace_id = $1 AND id = $2',
			[a.workspaceId, orderId]
		);
		expect(shipped[0].tracking_number).toBe('SPXID0123456789');
		expect(shipped[0].shipped_at).toBeNull();
		expect(await a.count('marketplace_tracking_events')).toBe(1);

		seed.orders[orderSn] = shopeeOrderDetail({
			orderSn,
			status: 'SHIPPED',
			buyerName: 'Budi Uji',
			createTime: 1660123000,
			lines: [kaos]
		});
		await receive(
			shopeeOrderStatusPush({ shopId, orderSn, status: 'SHIPPED', updateTime: 1660123900 })
		);
		await runMarketplacePass(deps, a.workspaceId);
		const picked = await q<{ shipped_at: Date | null; marketplace_status: string }>(
			'SELECT shipped_at, marketplace_status FROM sales_orders WHERE id = $1',
			[orderId]
		);
		expect(picked[0].shipped_at).not.toBeNull();
		expect(picked[0].marketplace_status).toBe('SHIPPED');

		a.idOf(
			await a.submit('marketplace_shop.set_sync', {
				shopId: shop,
				syncStock: true,
				syncPrice: true
			})
		);
		a.idOf(await a.submit('product.set_price', { productId, sellPriceIdr: 55000 }));
		a.idOf(await a.submit('product.set_price', { productId, sellPriceIdr: 60000 }));
		expect(await a.count('marketplace_sync_jobs', "kind = 'harga' AND status = 'menunggu'")).toBe(
			1
		);
		await runMarketplacePass(deps, a.workspaceId);
		const priced = await q<{ status: string; sent_value: string }>(
			"SELECT status, sent_value FROM marketplace_sync_jobs WHERE workspace_id = $1 AND kind = 'harga'",
			[a.workspaceId]
		);
		expect(priced).toHaveLength(1);
		expect(priced[0].status).toBe('disimulasikan');
		expect(Number(priced[0].sent_value)).toBe(60000);
		const priceCall = simulation.calls.find((call) => call.url.includes('/product/update_price'));
		expect(JSON.parse(priceCall!.body!)).toMatchObject({
			price_list: [{ model_id: 0, original_price: 60000 }]
		});

		seed.orders[orderSn] = shopeeOrderDetail({
			orderSn,
			status: 'CANCELLED',
			buyerName: 'Budi Uji',
			createTime: 1660123000,
			lines: [kaos],
			cancelReason: 'BUYER_REQUEST'
		});
		await receive(
			shopeeOrderStatusPush({ shopId, orderSn, status: 'CANCELLED', updateTime: 1660124000 })
		);
		await runMarketplacePass(deps, a.workspaceId);
		const cancel = await q<{ id: string; status: string; payload_hash: string }>(
			`SELECT id, status, payload_hash FROM proposals
			 WHERE workspace_id = $1 AND action_type = 'sales_order.set_status'`,
			[a.workspaceId]
		);
		expect(cancel.map((row) => row.status)).toEqual(['menunggu']);
		const status = async () =>
			(await q<{ status: string }>('SELECT status FROM sales_orders WHERE id = $1', [orderId]))[0]
				.status;
		expect(await status()).not.toBe('dibatalkan');
		const approved = await decideAndExecute(a.run, a.context, {
			proposalId: cancel[0].id,
			decision: 'setuju',
			payloadHash: cancel[0].payload_hash
		});
		expect(approved.kind).toBe('executed');
		expect(await status()).toBe('dibatalkan');
	});

	it('menahan pesanan dengan SKU asing sampai dipetakan, lalu memprosesnya', async () => {
		const a = await tenant('mp-map');
		const productId = a.idOf(
			await a.submit('product.create', { name: 'Topi', sku: 'TP-01', sellPriceIdr: 30000 })
		);
		const shop = a.idOf(
			await a.submit('marketplace_shop.map', {
				provider: 'shopee',
				externalShopId: String(shopId + 1),
				name: 'Toko Dua'
			})
		);
		const sn = '230101ABCDEF12';
		const { deps } = runnerFor({
			orders: {
				[sn]: shopeeOrderDetail({
					orderSn: sn,
					status: 'READY_TO_SHIP',
					buyerName: 'Sari',
					createTime: 1660123000,
					lines: [
						{ itemId: 9001, modelId: 7, sku: 'BEDA-01', name: 'Topi Merah', qty: 1, price: 30000 }
					]
				})
			}
		});
		await receive(
			shopeeOrderStatusPush({
				shopId: shopId + 1,
				orderSn: sn,
				status: 'READY_TO_SHIP',
				updateTime: 1660123127
			})
		);
		await runMarketplacePass(deps, a.workspaceId);
		expect(await a.count('sales_orders')).toBe(0);
		expect(await a.count('marketplace_events', "status = 'butuh_pemetaan'")).toBe(1);

		a.idOf(
			await a.submit('marketplace_item.map', {
				shopId: shop,
				productId,
				externalItemId: '9001',
				externalModelId: '7'
			})
		);
		expect(await a.count('marketplace_events', "status = 'menunggu'")).toBe(1);
		await runMarketplacePass(deps, a.workspaceId);
		expect(await a.count('sales_orders')).toBe(1);
		expect(await a.count('marketplace_events', "status = 'selesai'")).toBe(1);
	});

	it('mengulang kiriman stok yang gagal sementara dan menyerah pada galat tetap', async () => {
		const a = await tenant('mp-retry');
		const productId = a.idOf(
			await a.submit('product.create', { name: 'Tas', sku: 'TS-01', sellPriceIdr: 90000 })
		);
		const shop = a.idOf(
			await a.submit('marketplace_shop.map', {
				provider: 'shopee',
				externalShopId: String(shopId + 2),
				name: 'Toko Tiga'
			})
		);
		await a.submit('marketplace_item.map', {
			shopId: shop,
			productId,
			externalItemId: '777',
			externalModelId: '0'
		});
		a.idOf(await a.submit('stock.adjust', { productId, qtyDelta: '4', reason: 'penyesuaian' }));
		await database.admin.query("UPDATE marketplace_shops SET mode = 'tersambung' WHERE id = $1", [
			shop
		]);

		const trigger = await a.submit(
			'marketplace_sync.trigger',
			{ shopId: shop, kind: 'stok' },
			'propose'
		);
		expect(trigger.kind).toBe('pending');

		await database.admin.query(
			`INSERT INTO marketplace_sync_jobs (workspace_id, shop_id, product_id, kind) VALUES ($1, $2, $3, 'stok')`,
			[a.workspaceId, shop, productId]
		);
		const { deps, real } = runnerFor({});
		let reply: { status: number; json: unknown } = { status: 503, json: null };
		deps.realTransport = (request) => {
			real.calls.push(request);
			return Promise.resolve(reply);
		};
		await runMarketplacePass(deps, a.workspaceId);
		const retry = await q<{ status: string; attempts: number; later: boolean }>(
			'SELECT status, attempts, last_error, next_attempt_at > now() AS later FROM marketplace_sync_jobs WHERE workspace_id = $1',
			[a.workspaceId]
		);
		expect(retry[0]).toMatchObject({ status: 'menunggu', attempts: 1, later: true });
		const url = new URL(real.calls[0].url);
		expect(url.searchParams.get('sign')).toMatch(/^[0-9a-f]{64}$/);
		expect(url.searchParams.get('access_token')).toBe('token-uji');

		await database.admin.query(
			'UPDATE marketplace_sync_jobs SET next_attempt_at = now() WHERE workspace_id = $1',
			[a.workspaceId]
		);
		reply = { status: 200, json: { error: 'error_param', message: 'wrong item' } };
		await runMarketplacePass(deps, a.workspaceId);
		const failed = await q<{ status: string; last_error: string }>(
			'SELECT status, attempts, last_error FROM marketplace_sync_jobs WHERE workspace_id = $1',
			[a.workspaceId]
		);
		expect(failed[0].status).toBe('gagal');
		expect(failed[0].last_error).toContain('error_param');
	});

	it('mengisolasi toko dan kejadian antar-tenant dan menolak ID toko ganda', async () => {
		const a = await tenant('mp-iso-a');
		const b = await tenant('mp-iso-b');
		a.idOf(
			await a.submit('marketplace_shop.map', {
				provider: 'shopee',
				externalShopId: '5551',
				name: 'Toko A'
			})
		);
		const dup = await b.submit('marketplace_shop.map', {
			provider: 'shopee',
			externalShopId: '5551',
			name: 'Toko B'
		});
		expect(dup.kind).toBe('failed');
		const seen = await database.app.query<{ count: string }>(
			'SELECT count(*) FROM marketplace_shops'
		);
		expect(Number(seen.rows[0].count)).toBe(0);
		const resolve = await database.app.query(
			"SELECT * FROM resolve_marketplace_shop('shopee', '5551')"
		);
		expect(resolve.rows).toHaveLength(1);
		const direct = await database.app
			.query('SELECT * FROM list_marketplace_workspaces()')
			.catch((e: unknown) => e);
		expect((direct as { code?: string }).code).toBe('42501');
	});

	it('menampilkan status sinkron ke agen tanpa membocorkan toko tenant lain', async () => {
		const a = await tenant('mp-tool-a');
		const b = await tenant('mp-tool-b');
		a.idOf(
			await a.submit('marketplace_shop.map', {
				provider: 'tiktok_shop',
				externalShopId: 'tt-9001',
				name: 'Toko TikTok A'
			})
		);
		const read = (t: typeof a) =>
			t.run((db) =>
				runTool(
					db,
					{ workspaceId: t.workspaceId, runId: crypto.randomUUID() },
					'marketplace_sync_status',
					{}
				)
			);
		const seenA = (await read(a)) as {
			ok: true;
			data: { shops: { name: string; modeLabel: string }[]; providers: { partner: string }[] };
		};
		expect(seenA.data.shops).toMatchObject([
			{ name: 'Toko TikTok A', modeLabel: 'Simulasi: belum tersambung' }
		]);
		expect(seenA.data.providers.every((p) => p.partner === 'butuh pendaftaran partner')).toBe(true);
		expect(((await read(b)) as { data: { shops: unknown[] } }).data.shops).toEqual([]);
	});

	it('menjalankan formulir Koneksi untuk toko, sinkron, dan antrean kosong', async () => {
		const a = await tenant('mp-form');
		expect(
			(
				await a.post(actions.mapMarketplaceShop, {
					provider: 'tiktok_shop',
					externalShopId: 'tt-form',
					name: 'Toko Form'
				})
			).done
		).toContain('Toko Form');
		const shopId = (
			await q<{ id: string }>('SELECT id FROM marketplace_shops WHERE workspace_id = $1', [
				a.workspaceId
			])
		)[0].id;
		await a.post(actions.setMarketplaceSync, { shopId, syncStock: 'true' });
		const row = (
			await q<{ sync_stock: boolean; sync_price: boolean }>(
				'SELECT sync_stock, sync_price FROM marketplace_shops WHERE id = $1',
				[shopId]
			)
		)[0];
		expect(row).toEqual({ sync_stock: true, sync_price: false });
		const empty = (await a.post(actions.syncMarketplace, { shopId, kind: 'stok' })) as {
			data: { message: string };
		};
		expect(empty.data.message).toContain('Belum ada produk');
	});

	it('menolak webhook bila kredensial partner belum diisi di server', async () => {
		const result = await receiveWebhook({
			pool: database.app,
			env: { MARKETPLACE_PUBLIC_ORIGIN: origin },
			provider: 'shopee',
			pathname: path,
			authorization: 'x',
			rawBody: '{}'
		});
		expect(result.status).toBe(503);
	});
});
