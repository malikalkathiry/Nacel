import { describe, expect, it } from 'vitest';
import { listLocations, listProducts } from '../../src/lib/server/catalog/read.ts';
import { getSalesOrder, listChannelListings } from '../../src/lib/server/sales/read.ts';
import { actions as penjualanActions } from '../../src/routes/(app)/penjualan/[id]/+page.server.ts';
import { actions as imporActions } from '../../src/routes/(app)/penjualan/impor/+page.server.ts';
import { actions as stokActions } from '../../src/routes/(app)/stok/+page.server.ts';
import { gatewayTenant } from '../support/gateway-tenant.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

type Outcome = { done?: string; status?: number; data?: { message?: string } };

async function tenant(label: string) {
	const t = await gatewayTenant(database, label);
	const submit = (
		action: (event: never) => unknown,
		fields: Array<[string, string]>,
		params: Record<string, string> = {}
	) => {
		const body = new FormData();
		for (const [name, value] of fields) body.append(name, value);
		body.set('idempotencyKey', crypto.randomUUID());
		const event = {
			request: new Request('http://localhost/form', { method: 'POST', body }),
			params,
			locals: {
				session: { userId: t.userId, workspaceId: t.workspaceId },
				withWorkspace: t.run
			}
		};
		return action(event as never) as Promise<Outcome>;
	};
	return { ...t, submit };
}

async function movementsOf(t: Awaited<ReturnType<typeof tenant>>, reason: string) {
	return t.query<{ qty_delta: string }>(
		`select qty_delta::text from stock_movements where reason = '${reason}' order by qty_delta`
	);
}

describe('form halaman Stok untuk opname, transfer, dan lokasi non-jual', () => {
	it('opname menulis selisih, menolak tanpa selisih, transfer memindahkan, dan lokasi non-jual tersimpan', async () => {
		const t = await tenant('pg-stok');
		await t.submit(stokActions.createLocation, [['name', 'Rak Jual']]);
		await t.submit(stokActions.createLocation, [
			['name', 'Karantina'],
			['unsellable', 'on']
		]);
		const locations = await t.run(listLocations);
		const rak = locations.find((l) => l.name === 'Rak Jual')!;
		const karantina = locations.find((l) => l.name === 'Karantina')!;
		expect(rak.sellable).toBe(true);
		expect(karantina.sellable).toBe(false);

		await t.submit(stokActions.createProduct, [['name', 'Kaos Polos']]);
		const [kaos] = await t.run(listProducts);
		await t.submit(stokActions.adjustStock, [
			['productId', kaos.id],
			['direction', 'tambah'],
			['qty', '10'],
			['locationId', rak.id]
		]);

		const same = await t.submit(stokActions.countStock, [
			['productId', kaos.id],
			['locationId', rak.id],
			['systemQty', '10'],
			['countedQty', '10']
		]);
		expect(same.done).toBeUndefined();

		const counted = await t.submit(stokActions.countStock, [
			['productId', kaos.id],
			['locationId', rak.id],
			['systemQty', '10'],
			['countedQty', '8'],
			['note', 'Hitung akhir bulan']
		]);
		expect(counted.done).toBeDefined();
		expect((await movementsOf(t, 'opname')).map((row) => Number(row.qty_delta))).toEqual([-2]);

		const moved = await t.submit(stokActions.transferStock, [
			['productId', kaos.id],
			['fromLocationId', rak.id],
			['toLocationId', karantina.id],
			['qty', '3']
		]);
		expect(moved.done).toBeDefined();
		expect((await movementsOf(t, 'transfer')).map((row) => Number(row.qty_delta))).toEqual([-3, 3]);

		const [after] = await t.run(listProducts);
		expect(after).toMatchObject({ quantityOnHand: '8.000', quantityAvailable: '5.000' });
	});
});

describe('form halaman detail pesanan untuk batalkan sisa dan retur rusak', () => {
	it('membatalkan sisa lewat form lalu mencatat retur rusak', async () => {
		const t = await tenant('pg-order');
		await t.submit(stokActions.createProduct, [['name', 'Kaos Polos']]);
		const [kaos] = await t.run(listProducts);
		await t.gateway('stock.adjust', { productId: kaos.id, qtyDelta: '10', reason: 'penyesuaian' });
		const orderId = await t.create('sales_order.create', {
			channel: 'shopee',
			externalRef: 'SHP-PG',
			buyerName: 'Dewi',
			lines: [{ productId: kaos.id, qty: '5', unitPriceIdr: 10000 }]
		});
		const [line] = (await t.run((db) => getSalesOrder(db, orderId)))!.lines;
		const params = { id: orderId };

		await t.gateway('sales_order.ship', { orderId, lines: [{ lineId: line.id, qty: '2' }] });
		const canceled = await t.submit(penjualanActions.cancelRemaining, [], params);
		expect(canceled.done).toBeDefined();
		const detail = (await t.run((db) => getSalesOrder(db, orderId)))!;
		expect(detail).toMatchObject({ status: 'dikirim', totalIdr: 20000 });
		expect(detail.lines[0]).toMatchObject({ shippedQty: '2.000', canceledQty: '3.000' });

		const returned = await t.submit(
			penjualanActions.returnOrder,
			[
				['lineId', line.id],
				['qty', '1'],
				['condition', 'rusak']
			],
			params
		);
		expect(returned.done).toBeDefined();
		expect((await movementsOf(t, 'rusak')).map((row) => Number(row.qty_delta))).toEqual([-1]);
		expect((await movementsOf(t, 'retur')).map((row) => Number(row.qty_delta))).toEqual([1]);
		const [after] = await t.run(listProducts);
		expect(after.quantityOnHand).toBe('8.000');
	});
});

describe('form halaman Impor Penjualan untuk pemetaan dan hitung ulang', () => {
	it('memetakan SKU kanal, menghitung ulang draf, lalu melepas pemetaan', async () => {
		const t = await tenant('pg-impor');
		await t.submit(stokActions.createProduct, [
			['name', 'Kaos Polos'],
			['sku', 'KAOS']
		]);
		const [kaos] = await t.run(listProducts);
		const batch = await t.gateway('sales_import.create', {
			channel: 'shopee',
			fileName: 'laporan.csv',
			fileSha256: 'a'.repeat(64),
			rows: [
				{
					rowNo: 1,
					externalRef: 'SHP-1',
					buyerName: 'Eka',
					skuRaw: 'SHP-KAOS',
					qty: '1',
					unitPriceIdr: 10000
				}
			]
		});
		const batchId = (batch as { proposal: { result: { entityId: string } } }).proposal.result
			.entityId;

		const mapped = await t.submit(imporActions.mapListing, [
			['channel', 'shopee'],
			['channelSku', 'SHP-KAOS'],
			['productId', kaos.id]
		]);
		expect(mapped.done).toBeDefined();
		const [listing] = await t.run(listChannelListings);
		expect(listing).toMatchObject({ channelSku: 'SHP-KAOS', productName: 'Kaos Polos' });

		const recalculated = await t.submit(imporActions.reclassify, [['batchId', batchId]]);
		expect(recalculated.done).toBeDefined();

		const released = await t.submit(imporActions.unmapListing, [['listingId', listing.id]]);
		expect(released.done).toBeDefined();
		expect(await t.run(listChannelListings)).toHaveLength(0);
	});
});
