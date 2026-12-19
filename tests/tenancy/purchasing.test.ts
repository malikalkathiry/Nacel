import { describe, expect, it } from 'vitest';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import {
	getPurchaseOrder,
	listProducts,
	listPurchaseOrders,
	listReceivedItems,
	listSupplierPrices,
	listStockBuckets,
	listSuppliers
} from '../../src/lib/server/catalog/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { actions as orderActions } from '../../src/routes/(app)/stok/po/[id]/+page.server.ts';
import { actions as newOrderActions } from '../../src/routes/(app)/stok/po/baru/+page.server.ts';
import { actions as supplierActions } from '../../src/routes/(app)/stok/pemasok/+page.server.ts';
import { actions as stokActions } from '../../src/routes/(app)/stok/+page.server.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

type Fields = [string, string][];

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const submit = (
		action: (event: never) => unknown,
		fields: Fields,
		options: { key?: string; id?: string } = {}
	) => {
		const body = new FormData();
		for (const [name, value] of fields) body.append(name, value);
		body.set('idempotencyKey', options.key ?? crypto.randomUUID());
		const event = {
			request: new Request('http://localhost/form', { method: 'POST', body }),
			params: { id: options.id ?? '' },
			locals: {
				session: { userId: created.userId, workspaceId: created.workspaceId },
				withWorkspace: run
			}
		};
		return action(event as never) as Promise<{ done?: string; status?: number }>;
	};
	return { ...created, run, submit };
}

async function setup(label: string) {
	const t = await tenant(label);
	await t.submit(supplierActions.createSupplier, [
		['name', 'CV Kain Jaya'],
		['phone', '0812 3456 7890'],
		['leadTimeDays', '3']
	]);
	await t.submit(stokActions.createProduct, [['name', 'Kain Katun']]);
	await t.submit(stokActions.createProduct, [['name', 'Benang']]);
	const [supplier] = await t.run(listSuppliers);
	const products = await t.run(listProducts);
	const katun = products.find((p) => p.name === 'Kain Katun')!;
	const benang = products.find((p) => p.name === 'Benang')!;
	const draft = await t.submit(newOrderActions.create, [
		['supplierId', supplier.id],
		['productId', katun.id],
		['qty', '2,5'],
		['unitPriceIdr', '10.001'],
		['productId', benang.id],
		['qty', '4'],
		['unitPriceIdr', '2500']
	]);
	const [order] = await t.run(listPurchaseOrders);
	return { t, supplier, katun, benang, order, draft };
}

describe('pemasok dan PO', () => {
	it('pemasok tersimpan dengan nomor E.164 dan PO dibuat dengan total dihitung server', async () => {
		const { t, supplier, order, draft } = await setup('po-buat');
		expect(supplier).toMatchObject({ name: 'CV Kain Jaya', phoneE164: '+6281234567890' });
		expect(draft.done).toContain('CV Kain Jaya');
		expect(order).toMatchObject({ number: 'PO-0001', status: 'draf', totalIdr: 35003 });
		const detail = await t.run((db) => getPurchaseOrder(db, order.id));
		expect(detail?.lines).toHaveLength(2);
		const stocks = await t.run(listProducts);
		expect(stocks.every((product) => product.quantityOnHand === '0')).toBe(true);
	});

	it('nomor PO berurutan dan lini duplikat atau kosong ditolak', async () => {
		const { t, supplier, katun } = await setup('po-nomor');
		const again = await t.submit(newOrderActions.create, [
			['supplierId', supplier.id],
			['productId', katun.id],
			['qty', '1'],
			['unitPriceIdr', '500']
		]);
		expect(again.done).toBeDefined();
		expect((await t.run(listPurchaseOrders)).map((o) => o.number)).toEqual(['PO-0002', 'PO-0001']);

		const duplicate = await t.submit(newOrderActions.create, [
			['supplierId', supplier.id],
			['productId', katun.id],
			['qty', '1'],
			['unitPriceIdr', '500'],
			['productId', katun.id],
			['qty', '1'],
			['unitPriceIdr', '500']
		]);
		expect(duplicate.status).toBe(400);
		const empty = await t.submit(newOrderActions.create, [
			['supplierId', supplier.id],
			['productId', ''],
			['qty', ''],
			['unitPriceIdr', '']
		]);
		expect(empty.status).toBe(400);
		expect(await t.run(listPurchaseOrders)).toHaveLength(2);
	});

	it('Pesan mengubah status tanpa mengubah stok dan tidak bisa diulang', async () => {
		const { t, order } = await setup('po-pesan');
		const placed = await t.submit(orderActions.place, [], { id: order.id });
		expect(placed.done).toContain('PO-0001');
		expect((await t.run(listPurchaseOrders))[0].status).toBe('dipesan');
		expect((await t.run(listProducts)).every((p) => p.quantityOnHand === '0')).toBe(true);
		const twice = await t.submit(orderActions.place, [], { id: order.id });
		expect(twice.status).toBe(422);
	});

	it('terima sebagian lalu penuh menambah stok per batch dan menyelesaikan PO', async () => {
		const { t, order, katun, benang } = await setup('po-terima');
		const early = await t.submit(
			orderActions.receive,
			[
				['lineId', 'x'],
				['qty', '1']
			],
			{
				id: order.id
			}
		);
		expect(early.status).toBe(400);
		await t.submit(orderActions.place, [], { id: order.id });
		const lines = (await t.run((db) => getPurchaseOrder(db, order.id)))!.lines;
		const katunLine = lines.find((l) => l.productName === 'Kain Katun')!;
		const benangLine = lines.find((l) => l.productName === 'Benang')!;

		const key = crypto.randomUUID();
		const partial: Fields = [
			['lineId', katunLine.id],
			['qty', '1'],
			['batch', 'B1'],
			['expiresOn', '2099-01-01'],
			['lineId', benangLine.id],
			['qty', '']
		];
		const first = await t.submit(orderActions.receive, partial, { id: order.id, key });
		expect(first.done).toContain('PO-0001');
		const replay = await t.submit(orderActions.receive, partial, { id: order.id, key });
		expect(replay.done).toBe(first.done);
		let stock = await t.run(listProducts);
		expect(stock.find((p) => p.id === katun.id)?.quantityOnHand).toBe('1.000');
		expect((await t.run(listPurchaseOrders))[0].status).toBe('dipesan');
		const buckets = await t.run(listStockBuckets);
		expect(buckets).toHaveLength(1);
		expect(buckets[0]).toMatchObject({ batch: 'B1', productId: katun.id });

		const tooMuch = await t.submit(
			orderActions.receive,
			[
				['lineId', katunLine.id],
				['qty', '5']
			],
			{ id: order.id }
		);
		expect(tooMuch.status).toBe(422);

		const rest = await t.submit(
			orderActions.receive,
			[
				['lineId', katunLine.id],
				['qty', '1,5'],
				['lineId', benangLine.id],
				['qty', '4']
			],
			{ id: order.id }
		);
		expect(rest.done).toBeDefined();
		stock = await t.run(listProducts);
		expect(stock.find((p) => p.id === katun.id)?.quantityOnHand).toBe('2.500');
		expect(stock.find((p) => p.id === benang.id)?.quantityOnHand).toBe('4.000');
		expect((await t.run(listPurchaseOrders))[0].status).toBe('selesai');
		const after = await t.submit(
			orderActions.receive,
			[
				['lineId', katunLine.id],
				['qty', '1']
			],
			{ id: order.id }
		);
		expect(after.status).toBe(422);
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('tenant lain tidak melihat atau mengubah PO ini', async () => {
		const { order } = await setup('po-milik');
		const other = await tenant('po-asing');
		expect(await other.run(listPurchaseOrders)).toHaveLength(0);
		expect(await other.run(listSuppliers)).toHaveLength(0);
		expect(await other.run((db) => getPurchaseOrder(db, order.id))).toBeNull();
		const place = await other.submit(orderActions.place, [], { id: order.id });
		expect(place.status).toBe(409);
	});

	it('harga pemasok disimpan, diganti dengan upsert, dan terisolasi per tenant', async () => {
		const { t, supplier, katun } = await setup('po-harga');
		const set = (price: string, minQty?: string) =>
			t.submit(supplierActions.setPrice, [
				['supplierId', supplier.id],
				['productId', katun.id],
				['unitPriceIdr', price],
				...(minQty ? ([['minQty', minQty]] as Fields) : [])
			]);
		expect((await set('12.500', '2,5')).done).toContain('Kain Katun');
		await set('13000');
		const prices = await t.run(listSupplierPrices);
		expect(prices).toHaveLength(1);
		expect(prices[0]).toMatchObject({ unitPriceIdr: 13000, productId: katun.id, minQty: '1.000' });
		const other = await tenant('po-harga-asing');
		expect(await other.run(listSupplierPrices)).toHaveLength(0);
		const foreign = await other.submit(supplierActions.setPrice, [
			['supplierId', supplier.id],
			['productId', katun.id],
			['unitPriceIdr', '1']
		]);
		expect(foreign.status).toBe(422);
	});

	it('barang diterima mencatat PO, lokasi dan batch, dan progres item PO naik', async () => {
		const { t, order } = await setup('po-diterima');
		await t.submit(orderActions.place, [], { id: order.id });
		const lines = (await t.run((db) => getPurchaseOrder(db, order.id)))!.lines;
		const benang = lines.find((l) => l.productName === 'Benang')!;
		await t.submit(
			orderActions.receive,
			[
				['lineId', benang.id],
				['qty', '4'],
				['batch', 'BN-1']
			],
			{ id: order.id }
		);
		const items = await t.run(listReceivedItems);
		expect(items).toHaveLength(1);
		expect(items[0]).toMatchObject({ poNumber: 'PO-0001', productName: 'Benang', batch: 'BN-1' });
		const [listed] = await t.run(listPurchaseOrders);
		expect(listed).toMatchObject({ lineCount: 2, receivedLines: 1, status: 'dipesan' });
	});
});
