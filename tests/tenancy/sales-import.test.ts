import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
	listProducts,
	listStockBuckets,
	listLocations
} from '../../src/lib/server/catalog/read.ts';
import { listConnectionsOverview } from '../../src/lib/server/connections/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { decideAndExecute, submitProposal } from '../../src/lib/server/gateway/service.ts';
import {
	getSalesImportBatch,
	getSalesOrder,
	listSalesImportBatches,
	listSalesOrders
} from '../../src/lib/server/sales/read.ts';
import { actions as importActions } from '../../src/routes/(app)/penjualan/impor/+page.server.ts';
import { actions as stokActions } from '../../src/routes/(app)/stok/+page.server.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

type Fields = [string, string][];

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const submit = (action: (event: never) => unknown, fields: Fields) => {
		const body = new FormData();
		for (const [name, value] of fields) body.append(name, value);
		body.set('idempotencyKey', crypto.randomUUID());
		const event = {
			request: new Request('http://localhost/form', { method: 'POST', body }),
			params: {},
			locals: {
				session: { userId: created.userId, workspaceId: created.workspaceId },
				withWorkspace: run
			}
		};
		return action(event as never) as Promise<{ done?: string; status?: number }>;
	};
	const gateway = (
		actionType: string,
		params: unknown,
		options: { actor?: 'user' | 'agent'; mode?: 'direct' | 'propose' } = {}
	) =>
		run((db) =>
			submitProposal(
				db,
				{
					workspaceId: created.workspaceId,
					actor:
						options.actor === 'agent'
							? { type: 'agent', id: null }
							: { type: 'user', id: created.userId }
				},
				{
					actionType,
					params,
					idempotencyKey: crypto.randomUUID(),
					mode: options.mode ?? (options.actor === 'agent' ? 'propose' : 'direct')
				}
			)
		);
	const approve = (proposalId: string, payloadHash: string) =>
		decideAndExecute(
			run,
			{ workspaceId: created.workspaceId, actor: { type: 'user', id: created.userId } },
			{ proposalId, decision: 'setuju', payloadHash }
		);
	return { ...created, run, submit, gateway, approve };
}

async function setup(label: string) {
	const t = await tenant(label);
	await t.submit(stokActions.createProduct, [
		['name', 'Kaos Polos'],
		['sku', 'KAOS-01']
	]);
	await t.submit(stokActions.createProduct, [
		['name', 'Celana Chino'],
		['sku', 'CELANA-01']
	]);
	await t.gateway('stock_location.create', { name: 'Rak 1' });
	const products = await t.run(listProducts);
	const [rak] = await t.run(listLocations);
	const kaos = products.find((p) => p.sku === 'KAOS-01')!;
	const celana = products.find((p) => p.sku === 'CELANA-01')!;
	return { t, kaos, celana, rak };
}

describe('impor laporan penjualan', () => {
	it('menolak sales_import.create dari agen dan menegakkan file_sha256 unik kecuali dibatalkan', async () => {
		const { t } = await setup('imp-auth');
		const rows = [
			{
				rowNo: 1,
				externalRef: 'SHP-100',
				buyerName: 'Bu S***',
				skuRaw: 'KAOS-01',
				qty: '2',
				unitPriceIdr: 50000
			}
		];
		const hash = sha('file-1');

		const byAgent = await t.gateway(
			'sales_import.create',
			{ channel: 'shopee', fileName: 'lap.csv', fileSha256: hash, rows },
			{ actor: 'agent' }
		);
		expect(byAgent.kind).toBe('rejected');
		if (byAgent.kind === 'rejected') expect(byAgent.code).toBe('forbidden');

		const first = await t.gateway('sales_import.create', {
			channel: 'shopee',
			fileName: 'lap.csv',
			fileSha256: hash,
			rows
		});
		expect(first.kind).toBe('executed');
		const batchId = (
			(first as Extract<typeof first, { kind: 'executed' }>).proposal.result as { entityId: string }
		).entityId;

		const dupFile = await t.gateway('sales_import.create', {
			channel: 'shopee',
			fileName: 'lap-copy.csv',
			fileSha256: hash,
			rows
		});
		expect(dupFile.kind).toBe('failed');

		const beforeCancel = await t.run((db) => listConnectionsOverview(db));
		expect(beforeCancel.latestSalesImport?.fileName).toBe('lap.csv');

		const cancelled = await t.gateway('sales_import.cancel', { batchId });
		expect(cancelled.kind).toBe('executed');
		const afterCancel = await t.run((db) => listConnectionsOverview(db));
		expect(afterCancel.latestSalesImport).toBeNull();

		const reuploaded = await t.gateway('sales_import.create', {
			channel: 'shopee',
			fileName: 'lap-retry.csv',
			fileSha256: hash,
			rows
		});
		expect(reuploaded.kind).toBe('executed');
	});

	it('mengimpor mode menunggu, melewati duplikat tumpang tindih & konflik konkuren, serta menolak re-komit', async () => {
		const { t } = await setup('imp-menunggu');
		const csv1 = [
			'No. Pesanan,Pembeli,Telepon,SKU,Jumlah,Harga',
			'SHP-1,Bu S***,0812****89,KAOS-01,1,50000',
			'SHP-1,Bu S***,0812****89,KAOS-01,2,50000',
			',Tanpa Ref A,,KAOS-01,1,50000',
			',Tanpa Ref B,,KAOS-01,1,50000',
			'SHP-ERR,Andi,,KAOS-01,1,50000',
			'SHP-ERR,Andi,,SKU-TIDAK-ADA,1,50000',
			'SHP-2,Budi,081234567890,CELANA-01,1,80000'
		].join('\n');

		const created = await t.submit(importActions.create, [
			['channel', 'shopee'],
			['fileName', 'minggu1.csv'],
			['csvText', csv1],
			['colExternalRef', 'No. Pesanan'],
			['colBuyerName', 'Pembeli'],
			['colBuyerPhone', 'Telepon'],
			['colSku', 'SKU'],
			['colQty', 'Jumlah'],
			['colUnitPriceIdr', 'Harga']
		]);
		expect(created.done).toContain('minggu1.csv');

		const [batch1] = await t.run(listSalesImportBatches);
		expect(batch1).toMatchObject({ totalRows: 7, validRows: 3, errorRows: 4, skippedRows: 0 });
		const detail1 = (await t.run((db) => getSalesImportBatch(db, batch1.id)))!;
		expect(detail1.rows[2]).toMatchObject({ rowNo: 3, rowStatus: 'galat', externalRef: null });
		expect(detail1.rows[3]).toMatchObject({ rowNo: 4, rowStatus: 'galat', externalRef: null });
		expect(detail1.rows[4]).toMatchObject({ rowNo: 5, rowStatus: 'galat' });
		expect(detail1.rows[5]).toMatchObject({ rowNo: 6, rowStatus: 'galat' });

		const concurrentOrder = await t.gateway('sales_order.create', {
			channel: 'shopee',
			externalRef: 'SHP-2',
			buyerName: 'Masuk Lebih Dulu',
			lines: [
				{
					productId: (await t.run(listProducts)).find((p) => p.sku === 'CELANA-01')!.id,
					qty: '1',
					unitPriceIdr: 80000
				}
			]
		});
		expect(concurrentOrder.kind).toBe('executed');

		const committed = await t.submit(importActions.commit, [
			['batchId', batch1.id],
			['mode', 'menunggu']
		]);
		expect(committed.done).toContain('minggu1.csv');

		const orders = await t.run(listSalesOrders);
		expect(orders).toHaveLength(2);
		const shp1 = orders.find((o) => o.externalRef === 'SHP-1')!;
		expect(shp1).toMatchObject({
			status: 'menunggu',
			totalIdr: 150000,
			buyerCensored: true,
			contactId: null
		});

		const afterCommit = (await t.run((db) => getSalesImportBatch(db, batch1.id)))!;
		expect(afterCommit).toMatchObject({
			status: 'selesai',
			commitMode: 'menunggu',
			importedOrders: 1,
			skippedRows: 1,
			errorRows: 4
		});
		expect(afterCommit.rows.find((r) => r.externalRef === 'SHP-2')?.rowStatus).toBe('duplikat');

		const recommit = await t.gateway('sales_import.commit', {
			batchId: batch1.id,
			mode: 'menunggu'
		});
		expect(recommit.kind).toBe('failed');

		const csvOverlap = [
			'No. Pesanan,Pembeli,SKU,Jumlah,Harga',
			'SHP-1,Bu S***,KAOS-01,1,50000',
			'SHP-1,Bu S***,CELANA-01,1,80000',
			'SHP-3,Siti,KAOS-01,2,50000'
		].join('\n');
		await t.submit(importActions.create, [
			['channel', 'shopee'],
			['fileName', 'minggu2.csv'],
			['csvText', csvOverlap],
			['colExternalRef', 'No. Pesanan'],
			['colBuyerName', 'Pembeli'],
			['colSku', 'SKU'],
			['colQty', 'Jumlah'],
			['colUnitPriceIdr', 'Harga']
		]);
		const [batch2] = await t.run(listSalesImportBatches);
		expect(batch2).toMatchObject({ validRows: 1, skippedRows: 2, errorRows: 0 });
	});

	it('memotong stok FEFO pada mode terkirim_potong_stok dan rollback penuh bila stok kurang', async () => {
		const { t, kaos, rak } = await setup('imp-stok');
		await t.gateway('stock.adjust', {
			productId: kaos.id,
			qtyDelta: '2',
			reason: 'penyesuaian',
			locationId: rak.id,
			batch: 'EARLY',
			expiresOn: '2027-01-01'
		});
		await t.gateway('stock.adjust', {
			productId: kaos.id,
			qtyDelta: '3',
			reason: 'penyesuaian',
			locationId: rak.id,
			batch: 'LATE',
			expiresOn: '2027-06-01'
		});

		const draftTooMuch = await t.gateway('sales_import.create', {
			channel: 'tokopedia',
			fileName: 'kurang.csv',
			fileSha256: sha('kurang'),
			rows: [
				{
					rowNo: 1,
					externalRef: 'TKP-1',
					buyerName: 'A',
					skuRaw: 'KAOS-01',
					qty: '3',
					unitPriceIdr: 40000
				},
				{
					rowNo: 2,
					externalRef: 'TKP-2',
					buyerName: 'B',
					skuRaw: 'KAOS-01',
					qty: '3',
					unitPriceIdr: 40000
				}
			]
		});
		const badBatchId = (
			(draftTooMuch as Extract<typeof draftTooMuch, { kind: 'executed' }>).proposal.result as {
				entityId: string;
			}
		).entityId;

		const failCommit = await t.gateway('sales_import.commit', {
			batchId: badBatchId,
			mode: 'terkirim_potong_stok'
		});
		expect(failCommit.kind).toBe('failed');
		expect(await t.run(listSalesOrders)).toHaveLength(0);
		expect((await t.run(listProducts)).find((p) => p.id === kaos.id)?.quantityOnHand).toBe('5.000');

		const draftOk = await t.gateway('sales_import.create', {
			channel: 'tokopedia',
			fileName: 'cukup.csv',
			fileSha256: sha('cukup'),
			rows: [
				{
					rowNo: 1,
					externalRef: 'TKP-OK',
					buyerName: 'Dina',
					skuRaw: 'KAOS-01',
					qty: '4',
					unitPriceIdr: 45000
				}
			]
		});
		const okBatchId = (
			(draftOk as Extract<typeof draftOk, { kind: 'executed' }>).proposal.result as {
				entityId: string;
			}
		).entityId;

		const okCommit = await t.gateway('sales_import.commit', {
			batchId: okBatchId,
			mode: 'terkirim_potong_stok'
		});
		expect(okCommit.kind).toBe('executed');

		const [order] = await t.run(listSalesOrders);
		expect(order).toMatchObject({ status: 'dikirim', totalIdr: 180000, contactId: null });
		const detail = (await t.run((db) => getSalesOrder(db, order.id)))!;
		expect(detail.movements).toHaveLength(2);

		const buckets = await t.run(listStockBuckets);
		expect(buckets).toHaveLength(1);
		expect(buckets[0]).toMatchObject({ batch: 'LATE', quantityOnHand: '1.000' });
	});

	it('menolak persetujuan R2 basi (digantikan) dan menegakkan isolasi lintas workspace', async () => {
		const { t: a, kaos: kaosA } = await setup('imp-iso-a');
		const { t: b } = await setup('imp-iso-b');

		await a.gateway('stock.adjust', {
			productId: kaosA.id,
			qtyDelta: '5',
			reason: 'penyesuaian'
		});

		const draft = await a.gateway('sales_import.create', {
			channel: 'tiktok_shop',
			fileName: 'tt.csv',
			fileSha256: sha('tt'),
			rows: [
				{
					rowNo: 1,
					externalRef: 'TT-1',
					buyerName: 'Rina',
					skuRaw: 'KAOS-01',
					qty: '2',
					unitPriceIdr: 60000
				}
			]
		});
		const batchId = (
			(draft as Extract<typeof draft, { kind: 'executed' }>).proposal.result as { entityId: string }
		).entityId;

		expect(await b.run(listSalesImportBatches)).toHaveLength(0);
		expect(await b.run((db) => getSalesImportBatch(db, batchId))).toBeNull();
		const crossCommit = await b.gateway('sales_import.commit', { batchId, mode: 'menunggu' });
		expect(crossCommit.kind).toBe('rejected');
		if (crossCommit.kind === 'rejected') expect(crossCommit.code).toBe('not_found');

		const proposal = await a.gateway(
			'sales_import.commit',
			{ batchId, mode: 'terkirim_potong_stok' },
			{ actor: 'agent' }
		);
		expect(proposal.kind).toBe('pending');
		if (proposal.kind !== 'pending') throw new Error('harus menunggu');

		await a.gateway('stock.adjust', {
			productId: kaosA.id,
			qtyDelta: '-1',
			reason: 'penyesuaian'
		});

		const stale = await a.approve(proposal.proposal.id, proposal.proposal.payloadHash);
		expect(stale.kind).toBe('rejected');
		if (stale.kind === 'rejected') expect(stale.code).toBe('stale');
		expect(await a.run(listSalesOrders)).toHaveLength(0);
	});

	it('menangani komit impor konkuren dengan external_ref sama tanpa membatalkan grup valid lain', async () => {
		const { t } = await setup('imp-race');

		const draftA = await t.gateway('sales_import.create', {
			channel: 'shopee',
			fileName: 'race-a.csv',
			fileSha256: sha('race-a'),
			rows: [
				{
					rowNo: 1,
					externalRef: 'SHP-RACE',
					buyerName: 'Adi',
					skuRaw: 'KAOS-01',
					qty: '1',
					unitPriceIdr: 50000
				},
				{
					rowNo: 2,
					externalRef: 'SHP-A-ONLY',
					buyerName: 'Adi',
					skuRaw: 'KAOS-01',
					qty: '1',
					unitPriceIdr: 50000
				}
			]
		});
		const draftB = await t.gateway('sales_import.create', {
			channel: 'shopee',
			fileName: 'race-b.csv',
			fileSha256: sha('race-b'),
			rows: [
				{
					rowNo: 1,
					externalRef: 'shp-race',
					buyerName: 'Budi',
					skuRaw: 'CELANA-01',
					qty: '1',
					unitPriceIdr: 80000
				},
				{
					rowNo: 2,
					externalRef: 'SHP-B-ONLY',
					buyerName: 'Budi',
					skuRaw: 'CELANA-01',
					qty: '1',
					unitPriceIdr: 80000
				}
			]
		});
		const batchAId = (
			(draftA as Extract<typeof draftA, { kind: 'executed' }>).proposal.result as {
				entityId: string;
			}
		).entityId;
		const batchBId = (
			(draftB as Extract<typeof draftB, { kind: 'executed' }>).proposal.result as {
				entityId: string;
			}
		).entityId;

		const [resA, resB] = await Promise.allSettled([
			t.gateway('sales_import.commit', { batchId: batchAId, mode: 'menunggu' }),
			t.gateway('sales_import.commit', { batchId: batchBId, mode: 'menunggu' })
		]);
		expect(resA.status).toBe('fulfilled');
		expect(resB.status).toBe('fulfilled');
		if (resA.status === 'fulfilled') expect(resA.value.kind).toBe('executed');
		if (resB.status === 'fulfilled') expect(resB.value.kind).toBe('executed');

		const orders = await t.run(listSalesOrders);
		expect(orders.map((o) => o.externalRef).sort()).toEqual([
			'SHP-A-ONLY',
			'SHP-B-ONLY',
			expect.stringMatching(/^shp-race$/i)
		]);

		const batchA = (await t.run((db) => getSalesImportBatch(db, batchAId)))!;
		const batchB = (await t.run((db) => getSalesImportBatch(db, batchBId)))!;
		expect(batchA.importedOrders + batchB.importedOrders).toBe(3);
		expect(batchA.skippedRows + batchB.skippedRows).toBe(1);
	});

	it('tidak mengimpor baris yang galat di pratinjau walau tanggalnya tersimpan kosong', async () => {
		const { t } = await setup('imp-tanggal-galat');
		await t.submit(importActions.create, [
			['channel', 'tokopedia'],
			['fileName', 'tanggal.csv'],
			[
				'csvText',
				[
					'No,Tanggal,Pembeli,SKU,Jumlah,Harga',
					'TKP-OK,2026-12-20,Ani,KAOS-01,1,50000',
					'TKP-BAD,23/12/2026,Budi,KAOS-01,1,50000'
				].join('\n')
			],
			['colExternalRef', 'No'],
			['colOrderedOn', 'Tanggal'],
			['colBuyerName', 'Pembeli'],
			['colSku', 'SKU'],
			['colQty', 'Jumlah'],
			['colUnitPriceIdr', 'Harga']
		]);
		const [batch] = await t.run(listSalesImportBatches);
		const committed = await t.submit(importActions.commit, [
			['batchId', batch.id],
			['mode', 'menunggu']
		]);
		expect(committed.done).toContain('tanggal.csv');
		const orders = await t.run(listSalesOrders);
		expect(orders.map((o) => o.externalRef)).toEqual(['TKP-OK']);
		const detail = (await t.run((db) => getSalesImportBatch(db, batch.id)))!;
		expect(detail.rows.find((r) => r.externalRef === 'TKP-BAD')?.rowStatus).toBe('galat');
	});
});
