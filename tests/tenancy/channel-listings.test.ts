import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { getSalesImportBatch } from '../../src/lib/server/sales/read.ts';
import { failureCode } from '../support/errors.ts';
import { gatewayTenant } from '../support/gateway-tenant.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

async function setup(label: string) {
	const t = await gatewayTenant(database, label);
	const kaos = await t.create('product.create', { name: 'Kaos Polos', sku: 'KAOS-01' });
	await t.create('stock.adjust', { productId: kaos, qtyDelta: '20', reason: 'penyesuaian' });
	const row = (rowNo: number, ref: string, extra: Record<string, unknown> = {}) => ({
		rowNo,
		externalRef: ref,
		buyerName: 'Pembeli',
		skuRaw: 'KAOS-01',
		qty: '1',
		unitPriceIdr: 10000,
		...extra
	});
	const createBatch = async (
		rows: ReturnType<typeof row>[],
		extra: Record<string, unknown> = {}
	) => {
		const outcome = await t.gateway('sales_import.create', {
			channel: 'shopee',
			fileName: `laporan-${crypto.randomUUID().slice(0, 6)}.csv`,
			fileSha256: crypto.randomUUID().replaceAll('-', '').repeat(2),
			rows,
			...extra
		});
		if (outcome.kind !== 'executed') throw new Error(JSON.stringify(outcome));
		const batchId = (outcome.proposal.result as { entityId: string }).entityId;
		return {
			batchId,
			rows: async () => (await t.run((db) => getSalesImportBatch(db, batchId)))!.rows
		};
	};
	return { t, kaos, row, createBatch };
}

describe('pemetaan SKU kanal dan impor penjualan lanjutan', () => {
	it('memetakan SKU kanal lewat persetujuan, menghitung ulang draf, lalu commit memakai pemetaan', async () => {
		const { t, kaos, row, createBatch } = await setup('lst-map');
		const batch = await createBatch([row(1, 'SHP-1', { skuRaw: 'SHP-KAOS-M' })]);
		expect((await batch.rows())[0]).toMatchObject({
			rowStatus: 'galat',
			errorReason: 'Produk/SKU tidak ditemukan'
		});

		const proposed = await t.gateway(
			'channel_listing.map',
			{ mappings: [{ channel: 'shopee', channelSku: 'SHP-KAOS-M', productId: kaos }] },
			{ actor: 'agent' }
		);
		expect(proposed.kind).toBe('pending');
		if (proposed.kind !== 'pending') throw new Error('expected pending');
		expect((await t.query('SELECT 1 FROM channel_listings')).length).toBe(0);
		const approved = await t.approve(proposed.proposal.id, proposed.proposal.payloadHash);
		expect(approved.kind).toBe('executed');

		const dup = await t.gateway('channel_listing.map', {
			mappings: [{ channel: 'shopee', channelSku: 'shp-kaos-m', productId: kaos }]
		});
		expect(dup.kind).toBe('failed');

		const stillLocked = await t.gateway('sales_import.commit', { batchId: batch.batchId });
		expect(stillLocked.kind).toBe('executed');
		expect((await batch.rows())[0].rowStatus).toBe('galat');
		expect((await t.query('SELECT 1 FROM sales_orders')).length).toBe(0);

		const second = await createBatch([row(1, 'SHP-2', { skuRaw: 'SHP-KAOS-M' })]);
		const reclassified = await t.gateway('sales_import.reclassify', { batchId: second.batchId });
		expect(reclassified.kind).toBe('executed');
		expect((await second.rows())[0]).toMatchObject({ rowStatus: 'siap', productId: kaos });

		const pending = await t.gateway(
			'sales_import.commit',
			{ batchId: second.batchId },
			{ mode: 'propose' }
		);
		expect(pending.kind).toBe('pending');
		if (pending.kind !== 'pending') throw new Error('expected pending');
		expect(pending.proposal.impacts.join(' ')).toContain(
			'SKU kanal "SHP-KAOS-M" → Kaos Polos (KAOS-01)'
		);
		const committed = await t.approve(pending.proposal.id, pending.proposal.payloadHash);
		expect(committed.kind).toBe('executed');
		expect(await t.query('SELECT number FROM sales_orders')).toEqual([{ number: 'SO-0001' }]);
	});

	it('melepas pemetaan dengan persetujuan dan menolak peta bentrok antar produk aktif', async () => {
		const { t, kaos, row, createBatch } = await setup('lst-unmap');
		const mapped = await t.gateway('channel_listing.map', {
			mappings: [{ channel: 'shopee', channelSku: 'SKU-A', productId: kaos }]
		});
		expect(mapped.kind).toBe('executed');
		const [listing] = await t.query<{ id: string }>('SELECT id FROM channel_listings');

		const batch = await createBatch([row(1, 'SHP-9', { skuRaw: 'SKU-A' })]);
		await t.gateway('sales_import.reclassify', { batchId: batch.batchId });
		expect((await batch.rows())[0].rowStatus).toBe('siap');

		const agent = await t.gateway(
			'channel_listing.unmap',
			{ listingId: listing.id },
			{ actor: 'agent' }
		);
		expect(agent.kind).toBe('pending');
		const unmapped = await t.gateway('channel_listing.unmap', { listingId: listing.id });
		expect(unmapped.kind).toBe('executed');
		await t.gateway('sales_import.reclassify', { batchId: batch.batchId });
		expect((await batch.rows())[0].rowStatus).toBe('galat');
		const again = await t.gateway('channel_listing.unmap', { listingId: listing.id });
		expect(again.kind).toBe('rejected');
	});

	it('melewati baris berstatus batal dari marketplace dan menjaga predikat ON CONFLICT impor', async () => {
		const { t, row, createBatch } = await setup('lst-status');
		const batch = await createBatch(
			[
				row(1, 'SHP-A', { statusRaw: 'Dibatalkan' }),
				row(2, 'SHP-B', { statusRaw: 'Selesai' }),
				row(3, 'SHP-C')
			],
			{ skipStatuses: ['dibatalkan'] }
		);
		expect((await batch.rows()).map((r) => [r.externalRef, r.rowStatus])).toEqual([
			['SHP-A', 'dilewati'],
			['SHP-B', 'siap'],
			['SHP-C', 'siap']
		]);
		const committed = await t.gateway('sales_import.commit', { batchId: batch.batchId });
		expect(committed.kind).toBe('executed');
		expect(
			(
				await t.query<{ ref: string }>('SELECT external_ref AS ref FROM sales_orders ORDER BY seq')
			).map((r) => r.ref)
		).toEqual(['SHP-B', 'SHP-C']);
		const finalBatch = (await t.run((db) => getSalesImportBatch(db, batch.batchId)))!;
		expect(finalBatch).toMatchObject({ importedOrders: 2, skippedRows: 1 });

		const orderId = (
			await t.query<{ id: string }>("SELECT id FROM sales_orders WHERE external_ref = 'SHP-B'")
		)[0].id;
		await t.create('sales_order.set_status', { orderId, status: 'dibatalkan' });
		const replacement = await t.create('sales_order.create', {
			channel: 'shopee',
			externalRef: 'SHP-B',
			buyerName: 'Pengganti',
			lines: [
				{
					productId: (await t.query<{ id: string }>('SELECT id FROM products'))[0].id,
					qty: '1',
					unitPriceIdr: 1
				}
			]
		});
		expect(replacement).toBeTruthy();
		const reimport = await createBatch([row(1, 'SHP-B', { qty: '3' })]);
		expect((await reimport.rows())[0].rowStatus).toBe('berubah');
		const cancelledAgain = await t.gateway('sales_order.set_status', {
			orderId: replacement,
			status: 'dibatalkan'
		});
		expect(cancelledAgain.kind).toBe('executed');
		const afterCancel = await createBatch([row(1, 'SHP-B', { qty: '4' })]);
		expect((await afterCancel.rows())[0]).toMatchObject({ rowStatus: 'duplikat' });
		const committedAgain = await t.gateway('sales_import.commit', { batchId: afterCancel.batchId });
		expect(committedAgain.kind).toBe('executed');
		expect(
			await t.query(
				"SELECT 1 FROM sales_orders WHERE external_ref = 'SHP-B' AND status <> 'dibatalkan'"
			)
		).toHaveLength(0);
	});

	it('menandai duplikat yang isinya berbeda sebagai berubah dan tidak menerapkannya', async () => {
		const { t, kaos, row, createBatch } = await setup('lst-changed');
		await t.create('sales_order.create', {
			channel: 'shopee',
			externalRef: 'SHP-X',
			buyerName: 'Lama',
			lines: [{ productId: kaos, qty: '1', unitPriceIdr: 10000 }]
		});
		const same = await createBatch([row(1, 'SHP-X')]);
		expect((await same.rows())[0]).toMatchObject({
			rowStatus: 'duplikat',
			errorReason: 'Pesanan sudah ada'
		});
		const different = await createBatch([row(1, 'SHP-X', { qty: '2' })]);
		const [changed] = await different.rows();
		expect(changed.rowStatus).toBe('berubah');
		expect(changed.errorReason).toContain('total');
		const cancelledInReport = await createBatch([row(1, 'SHP-X', { statusRaw: 'Batal' })], {
			skipStatuses: ['Batal']
		});
		expect((await cancelledInReport.rows())[0].rowStatus).toBe('berubah');
		await t.gateway('sales_import.commit', { batchId: different.batchId });
		expect(await t.query('SELECT 1 FROM sales_orders')).toHaveLength(1);
	});

	it('mengisolasi channel_listings antar workspace dan menolak penulisan lintas tenant', async () => {
		const a = await setup('lst-iso-a');
		const b = await setup('lst-iso-b');
		await a.t.gateway('channel_listing.map', {
			mappings: [{ channel: 'shopee', channelSku: 'ISO-1', productId: a.kaos }]
		});
		expect(await b.t.query('SELECT * FROM channel_listings')).toHaveLength(0);
		const [listing] = await a.t.query<{ id: string }>('SELECT id FROM channel_listings');
		const crossUnmap = await b.t.gateway('channel_listing.unmap', { listingId: listing.id });
		expect(crossUnmap.kind).toBe('rejected');
		const crossMap = await b.t.gateway('channel_listing.map', {
			mappings: [{ channel: 'shopee', channelSku: 'ISO-2', productId: a.kaos }]
		});
		expect(crossMap.kind).toBe('rejected');
		expect(
			await failureCode(() =>
				b.t.run((db) =>
					db.execute(
						sql`INSERT INTO channel_listings (workspace_id, product_id, channel, channel_sku)
						    VALUES (${a.t.workspaceId}, ${a.kaos}, 'shopee', 'BOCOR')`
					)
				)
			)
		).toBe('42501');
		expect(
			await failureCode(() =>
				a.t.run((db) => db.execute(sql`UPDATE channel_listings SET channel_sku = 'X'`))
			)
		).toBe('42501');
	});
});
