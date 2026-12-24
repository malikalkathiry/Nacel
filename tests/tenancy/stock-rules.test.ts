import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { listProducts } from '../../src/lib/server/catalog/read.ts';
import { getSalesOrder } from '../../src/lib/server/sales/read.ts';
import { gatewayTenant } from '../support/gateway-tenant.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

async function setup(label: string) {
	const t = await gatewayTenant(database, label);
	const productId = await t.create('product.create', { name: 'Kopi Arabika', minStock: '5' });
	const gudang = await t.create('stock_location.create', { name: 'Gudang' });
	const toko = await t.create('stock_location.create', { name: 'Toko' });
	const karantina = await t.create('stock_location.create', { name: 'Karantina', sellable: false });
	const onHandOf = async (id = productId) =>
		Number((await t.run(listProducts)).find((p) => p.id === id)!.quantityOnHand);
	const movements = () =>
		t.query<{ reason: string; qty: string; location: string | null; note: string | null }>(
			`SELECT m.reason, m.qty_delta::text AS qty, l.name AS location, m.note
			 FROM stock_movements m LEFT JOIN stock_locations l ON l.id = m.location_id
			 ORDER BY m.created_at, m.qty_delta`
		);
	return { t, productId, gudang, toko, karantina, onHandOf, movements };
}

describe('aturan stok gudang', () => {
	it('opname mencatat selisih sebagai gerakan baru dan menolak hitungan basi', async () => {
		const { t, productId, gudang, onHandOf, movements } = await setup('stk-opname');
		await t.create('stock.adjust', {
			productId,
			qtyDelta: '10',
			reason: 'penyesuaian',
			locationId: gudang
		});

		const counted = await t.gateway('stock.count', {
			lines: [
				{
					productId,
					locationId: gudang,
					systemQty: '10',
					countedQty: '7',
					note: 'Hitung akhir bulan'
				}
			]
		});
		expect(counted.kind).toBe('executed');
		expect(await onHandOf()).toBe(7);
		expect((await movements()).at(-1)).toMatchObject({ reason: 'opname', qty: '-3.000' });

		const noDifference = await t.gateway('stock.count', {
			lines: [{ productId, locationId: gudang, systemQty: '7', countedQty: '7' }]
		});
		expect(noDifference.kind).toBe('failed');
		const stale = await t.gateway('stock.count', {
			lines: [{ productId, locationId: gudang, systemQty: '10', countedQty: '9' }]
		});
		expect(stale.kind).toBe('failed');
		expect(await onHandOf()).toBe(7);
	});

	it('opname yang disetujui setelah ada penerimaan barang gagal dan tidak menimpa penerimaan', async () => {
		const { t, productId, gudang, onHandOf } = await setup('stk-opname-po');
		await t.create('stock.adjust', {
			productId,
			qtyDelta: '10',
			reason: 'penyesuaian',
			locationId: gudang
		});
		const pending = await t.gateway(
			'stock.count',
			{ lines: [{ productId, locationId: gudang, systemQty: '10', countedQty: '8' }] },
			{ actor: 'agent' }
		);
		expect(pending.kind).toBe('pending');

		const supplierId = await t.create('supplier.create', { name: 'CV Biji Kopi' });
		const poId = await t.create('po.create_draft', {
			supplierId,
			lines: [{ productId, qty: '6', unitPriceIdr: 50000 }]
		});
		await t.create('po.place', { poId });
		const [line] = await t.query<{ id: string }>(
			`SELECT id FROM purchase_order_lines WHERE po_id = '${poId}'`
		);
		await t.create('po.receive', {
			poId,
			lines: [{ lineId: line.id, qty: '6', locationId: gudang }]
		});
		expect(await onHandOf()).toBe(16);

		if (pending.kind !== 'pending') throw new Error('expected pending');
		const approved = await t.approve(pending.proposal.id, pending.proposal.payloadHash);
		expect(['failed', 'rejected']).toContain(approved.kind);
		expect(await onHandOf()).toBe(16);
	});

	it('transfer memindahkan bucket dengan dua gerakan, total tetap, dan menjaga saldo asal', async () => {
		const { t, productId, gudang, toko, onHandOf, movements } = await setup('stk-transfer');
		await t.create('stock.adjust', {
			productId,
			qtyDelta: '10',
			reason: 'penyesuaian',
			locationId: gudang,
			batch: 'B1',
			expiresOn: '2027-03-01'
		});

		const moved = await t.gateway('stock.transfer', {
			productId,
			fromLocationId: gudang,
			toLocationId: toko,
			qty: '4',
			batch: 'B1',
			expiresOn: '2027-03-01'
		});
		expect(moved.kind).toBe('executed');
		expect(await onHandOf()).toBe(10);
		const transferRows = (await movements()).filter((row) => row.reason === 'transfer');
		expect(transferRows).toEqual([
			expect.objectContaining({ qty: '-4.000', location: 'Gudang' }),
			expect.objectContaining({ qty: '4.000', location: 'Toko' })
		]);
		const buckets = await t.query<{ location: string; qty: string }>(
			`SELECT l.name AS location, b.quantity_on_hand::text AS qty FROM stock_batches b
			 JOIN stock_locations l ON l.id = b.location_id ORDER BY l.name`
		);
		expect(buckets).toEqual([
			{ location: 'Gudang', qty: '6.000' },
			{ location: 'Toko', qty: '4.000' }
		]);

		const tooMuch = await t.gateway('stock.transfer', {
			productId,
			fromLocationId: gudang,
			toLocationId: toko,
			qty: '7',
			batch: 'B1',
			expiresOn: '2027-03-01'
		});
		expect(tooMuch.kind).toBe('failed');
		const sameLocation = await t.gateway('stock.transfer', {
			productId,
			fromLocationId: gudang,
			toLocationId: gudang,
			qty: '1'
		});
		expect(sameLocation.kind).toBe('rejected');

		const fromNoLocation = await t.create('stock.adjust', {
			productId,
			qtyDelta: '3',
			reason: 'penyesuaian'
		});
		expect(fromNoLocation).toBeTruthy();
		const fromNull = await t.gateway('stock.transfer', {
			productId,
			toLocationId: toko,
			qty: '3'
		});
		expect(fromNull.kind).toBe('executed');
	});

	it('lokasi tak-bisa-dijual tidak dihitung tersedia dan tidak dipakai FEFO atau kirim eksplisit', async () => {
		const { t, productId, gudang, karantina } = await setup('stk-sellable');
		await t.create('stock.adjust', {
			productId,
			qtyDelta: '10',
			reason: 'penyesuaian',
			locationId: gudang
		});
		await t.create('stock.transfer', {
			productId,
			fromLocationId: gudang,
			toLocationId: karantina,
			qty: '6'
		});
		const [row] = await t.query<{ on_hand: string; sellable: string; available: string }>(
			`SELECT quantity_sellable::text AS sellable, quantity_available::text AS available,
			        (SELECT quantity_on_hand::text FROM stock_levels) AS on_hand FROM stock_available`
		);
		expect(row).toEqual({ on_hand: '10.000', sellable: '4.000', available: '4.000' });

		const orderId = await t.create('sales_order.create', {
			channel: 'toko',
			buyerName: 'Sari',
			lines: [{ productId, qty: '8', unitPriceIdr: 20000 }]
		});
		const order = (await t.run((db) => getSalesOrder(db, orderId)))!;
		const fefo = await t.gateway('sales_order.ship', {
			orderId,
			lines: [{ lineId: order.lines[0].id, qty: '8' }]
		});
		expect(fefo.kind).toBe('failed');
		const explicit = await t.gateway('sales_order.ship', {
			orderId,
			lines: [{ lineId: order.lines[0].id, qty: '2', locationId: karantina }]
		});
		expect(explicit.kind).toBe('failed');
		const allowed = await t.gateway('sales_order.ship', {
			orderId,
			lines: [{ lineId: order.lines[0].id, qty: '4' }]
		});
		expect(allowed.kind).toBe('executed');
	});

	it('transfer tidak memicu stok menipis palsu tetapi pemindahan ke karantina memicunya', async () => {
		const { t, productId, gudang, toko, karantina } = await setup('stk-lowstock');
		await t.run((db) =>
			db.execute(
				sql`INSERT INTO automation_settings (workspace_id, low_stock) VALUES (${t.workspaceId}, true)`
			)
		);
		const events = async () =>
			(
				await database.admin.query<{ kind: string }>(
					'SELECT kind FROM automation_events WHERE workspace_id = $1',
					[t.workspaceId]
				)
			).rows.map((row) => row.kind);
		await t.create('stock.adjust', {
			productId,
			qtyDelta: '20',
			reason: 'penyesuaian',
			locationId: gudang
		});

		await t.create('stock.transfer', {
			productId,
			fromLocationId: gudang,
			toLocationId: toko,
			qty: '12'
		});
		expect(await events()).toEqual([]);

		await t.create('stock.transfer', {
			productId,
			fromLocationId: gudang,
			toLocationId: karantina,
			qty: '8'
		});
		expect(await events()).toEqual([]);
		await t.create('stock.transfer', {
			productId,
			fromLocationId: toko,
			toLocationId: karantina,
			qty: '8'
		});
		expect(await events()).toEqual(['stok_menipis']);
	});

	it('retur rusak mencatat masuk lalu rusak sehingga stok jual tidak bertambah', async () => {
		const { t, productId, gudang, onHandOf, movements } = await setup('stk-return');
		await t.create('stock.adjust', {
			productId,
			qtyDelta: '10',
			reason: 'penyesuaian',
			locationId: gudang
		});
		const orderId = await t.create('sales_order.create', {
			channel: 'toko',
			buyerName: 'Tono',
			lines: [{ productId, qty: '5', unitPriceIdr: 20000 }]
		});
		const lineId = (await t.run((db) => getSalesOrder(db, orderId)))!.lines[0].id;
		await t.create('sales_order.ship', { orderId, lines: [{ lineId, qty: '5' }] });
		expect(await onHandOf()).toBe(5);

		await t.create('sales_order.return', {
			orderId,
			lines: [{ lineId, qty: '2', condition: 'rusak' }]
		});
		expect(await onHandOf()).toBe(5);
		const trail = (await movements()).slice(-2).map((row) => `${row.reason}:${row.qty}`);
		expect(trail).toEqual(['rusak:-2.000', 'retur:2.000']);

		await t.create('sales_order.return', { orderId, lines: [{ lineId, qty: '1' }] });
		expect(await onHandOf()).toBe(6);
		expect((await t.run((db) => getSalesOrder(db, orderId)))!.lines[0].returnedQty).toBe('3.000');
	});

	it('barang rusak wajib bercatatan dan penerimaan PO bisa mencatat bagian rusak', async () => {
		const { t, productId, gudang, onHandOf, movements } = await setup('stk-damaged');
		const noNote = await t.gateway('stock.adjust', {
			productId,
			qtyDelta: '-1',
			reason: 'rusak'
		});
		expect(noNote.kind).toBe('rejected');

		const supplierId = await t.create('supplier.create', { name: 'PT Sumber' });
		const poId = await t.create('po.create_draft', {
			supplierId,
			lines: [{ productId, qty: '10', unitPriceIdr: 10000 }]
		});
		await t.create('po.place', { poId });
		const [line] = await t.query<{ id: string }>(
			`SELECT id FROM purchase_order_lines WHERE po_id = '${poId}'`
		);
		const tooManyDamaged = await t.gateway('po.receive', {
			poId,
			lines: [{ lineId: line.id, qty: '3', damagedQty: '4' }]
		});
		expect(tooManyDamaged.kind).toBe('rejected');

		await t.create('po.receive', {
			poId,
			lines: [{ lineId: line.id, qty: '10', damagedQty: '2', locationId: gudang }]
		});
		expect(await onHandOf()).toBe(8);
		expect((await movements()).map((row) => `${row.reason}:${row.qty}`)).toEqual([
			'rusak:-2.000',
			'penerimaan:10.000'
		]);
	});

	it('view alokasi dan tersedia tidak membocorkan produk workspace lain', async () => {
		const a = await setup('stk-iso-a');
		const b = await setup('stk-iso-b');
		await a.t.create('stock.adjust', {
			productId: a.productId,
			qtyDelta: '5',
			reason: 'penyesuaian'
		});
		const seenByB = await b.t.query<{ product_id: string }>(
			'SELECT product_id FROM stock_available UNION ALL SELECT product_id FROM stock_committed'
		);
		expect(seenByB.map((row) => row.product_id)).toEqual([b.productId]);
	});
});
