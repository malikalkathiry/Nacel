import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	listProducts,
	listStockBuckets,
	listLocations
} from '../../src/lib/server/catalog/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { decideAndExecute, submitProposal } from '../../src/lib/server/gateway/service.ts';
import {
	getSalesOrder,
	listSalesOrders,
	listSalesOrdersPage
} from '../../src/lib/server/sales/read.ts';
import { actions as newOrderActions } from '../../src/routes/(app)/penjualan/baru/+page.server.ts';
import { actions as orderActions } from '../../src/routes/(app)/penjualan/[id]/+page.server.ts';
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

async function setupStock(label: string) {
	const t = await tenant(label);
	await t.submit(stokActions.createProduct, [['name', 'Kaos Polos']]);
	await t.submit(stokActions.createProduct, [['name', 'Celana Chino']]);
	await t.gateway('stock_location.create', { name: 'Rak A' });
	await t.gateway('stock_location.create', { name: 'Rak B' });
	const products = await t.run(listProducts);
	const locations = await t.run(listLocations);
	const kaos = products.find((p) => p.name === 'Kaos Polos')!;
	const celana = products.find((p) => p.name === 'Celana Chino')!;
	const rakA = locations.find((l) => l.name === 'Rak A')!;
	const rakB = locations.find((l) => l.name === 'Rak B')!;
	return { t, kaos, celana, rakA, rakB };
}

describe('penjualan dan pesanan', () => {
	it('membuat pesanan dengan total dihitung server, nomor urut, deteksi sensor, dan ref unik per kanal', async () => {
		const { t, kaos, celana } = await setupStock('so-create');
		const contactRes = await t.gateway('contact.create', {
			name: 'Budi Santoso',
			phoneE164: '+6281234567890'
		});
		expect(contactRes.kind).toBe('executed');
		const contactId = (contactRes as Extract<typeof contactRes, { kind: 'executed' }>).proposal
			.result as { entityId: string };

		const created = await t.submit(newOrderActions.create, [
			['channel', 'shopee'],
			['externalRef', 'SHP-001'],
			['buyerName', 'Bu S***'],
			['buyerPhone', '0812****89'],
			['productId', kaos.id],
			['qty', '2,5'],
			['unitPriceIdr', '10.001'],
			['productId', celana.id],
			['qty', '4'],
			['unitPriceIdr', '2500']
		]);
		expect(created.done).toContain('Shopee');

		const [order] = await t.run(listSalesOrders);
		expect(order).toMatchObject({
			number: 'SO-0001',
			channel: 'shopee',
			externalRef: 'SHP-001',
			buyerName: 'Bu S***',
			buyerCensored: true,
			status: 'menunggu',
			totalIdr: 35003
		});

		const stocks = await t.run(listProducts);
		expect(stocks.every((p) => p.quantityOnHand === '0')).toBe(true);

		const censoredLinked = await t.gateway('sales_order.create', {
			channel: 'shopee',
			contactId: contactId.entityId,
			buyerName: 'Bu S***',
			lines: [{ productId: kaos.id, qty: '1', unitPriceIdr: 1000 }]
		});
		expect(censoredLinked.kind).toBe('failed');

		const dupRef = await t.gateway('sales_order.create', {
			channel: 'shopee',
			externalRef: 'shp-001',
			buyerName: 'Pembeli Lain',
			lines: [{ productId: kaos.id, qty: '1', unitPriceIdr: 1000 }]
		});
		expect(dupRef.kind).toBe('failed');

		const otherChannel = await t.gateway('sales_order.create', {
			channel: 'tokopedia',
			externalRef: 'SHP-001',
			contactId: contactId.entityId,
			lines: [{ productId: kaos.id, qty: '1', unitPriceIdr: 5000 }]
		});
		expect(otherChannel.kind).toBe('executed');
		expect((await t.run(listSalesOrders)).map((o) => o.number)).toEqual(['SO-0002', 'SO-0001']);
	});

	it('menegakkan tabel transisi status dan kelas risiko R1/R2', async () => {
		const { t, kaos } = await setupStock('so-status');
		const created = await t.gateway('sales_order.create', {
			channel: 'whatsapp',
			buyerName: 'Rina',
			lines: [{ productId: kaos.id, qty: '2', unitPriceIdr: 15000 }]
		});
		expect(created.kind).toBe('executed');
		const orderId = (
			(created as Extract<typeof created, { kind: 'executed' }>).proposal.result as {
				entityId: string;
			}
		).entityId;

		const toProcess = await t.gateway(
			'sales_order.set_status',
			{ orderId, status: 'diproses' },
			{ actor: 'agent' }
		);
		expect(toProcess.kind).toBe('executed');

		const invalidFinish = await t.gateway('sales_order.set_status', {
			orderId,
			status: 'selesai'
		});
		expect(invalidFinish.kind).toBe('failed');

		const cancelProposal = await t.gateway(
			'sales_order.set_status',
			{ orderId, status: 'dibatalkan' },
			{ actor: 'agent' }
		);
		expect(cancelProposal.kind).toBe('pending');
		if (cancelProposal.kind !== 'pending') throw new Error('harus menunggu');
		expect(cancelProposal.proposal.riskClass).toBe('R2');

		const approved = await t.approve(
			cancelProposal.proposal.id,
			cancelProposal.proposal.payloadHash
		);
		expect(approved.kind).toBe('executed');

		const afterTerminal = await t.gateway('sales_order.set_status', {
			orderId,
			status: 'diproses'
		});
		expect(afterTerminal.kind).toBe('failed');
	});

	it('memotong stok FEFO multi-bucket dan memulihkan bucket asal pada retur parsial dan penuh', async () => {
		const { t, kaos, rakA, rakB } = await setupStock('so-fefo');
		await t.gateway('stock.adjust', {
			productId: kaos.id,
			qtyDelta: '3',
			reason: 'penyesuaian',
			locationId: rakA.id,
			batch: 'B1',
			expiresOn: '2027-01-01'
		});
		await t.gateway('stock.adjust', {
			productId: kaos.id,
			qtyDelta: '5',
			reason: 'penyesuaian',
			locationId: rakB.id,
			batch: 'B2',
			expiresOn: '2027-06-01'
		});

		const created = await t.gateway('sales_order.create', {
			channel: 'toko',
			buyerName: 'Andi',
			lines: [{ productId: kaos.id, qty: '5', unitPriceIdr: 50000 }]
		});
		const orderId = (
			(created as Extract<typeof created, { kind: 'executed' }>).proposal.result as {
				entityId: string;
			}
		).entityId;
		const detail = (await t.run((db) => getSalesOrder(db, orderId)))!;
		const lineId = detail.lines[0].id;

		const shipped = await t.submit(
			orderActions.ship,
			[
				['lineId', lineId],
				['qty', '5']
			],
			{ id: orderId }
		);
		expect(shipped.done).toContain('SO-0001');

		const afterShip = (await t.run((db) => getSalesOrder(db, orderId)))!;
		expect(afterShip.status).toBe('dikirim');
		expect(afterShip.movements).toHaveLength(2);

		const bucketsAfterShip = await t.run(listStockBuckets);
		expect(bucketsAfterShip).toHaveLength(1);
		expect(bucketsAfterShip[0]).toMatchObject({
			locationId: rakB.id,
			batch: 'B2',
			expiresOn: '2027-06-01',
			quantityOnHand: '3.000'
		});

		const cancelAfterShip = await t.gateway('sales_order.set_status', {
			orderId,
			status: 'dibatalkan'
		});
		expect(cancelAfterShip.kind).toBe('failed');

		const partialReturn = await t.submit(
			orderActions.returnOrder,
			[
				['lineId', lineId],
				['qty', '1']
			],
			{ id: orderId }
		);
		expect(partialReturn.done).toContain('SO-0001');
		const afterPartial = (await t.run((db) => getSalesOrder(db, orderId)))!;
		expect(afterPartial.status).toBe('dikirim');
		const bucketsAfterPartial = await t.run(listStockBuckets);
		expect(bucketsAfterPartial).toHaveLength(1);
		expect(bucketsAfterPartial[0]).toMatchObject({
			locationId: rakB.id,
			batch: 'B2',
			quantityOnHand: '4.000'
		});

		const fullReturn = await t.submit(
			orderActions.returnOrder,
			[
				['lineId', lineId],
				['qty', '4']
			],
			{ id: orderId }
		);
		expect(fullReturn.done).toContain('SO-0001');
		const afterFull = (await t.run((db) => getSalesOrder(db, orderId)))!;
		expect(afterFull.status).toBe('diretur');

		const restoredBuckets = await t.run(listStockBuckets);
		expect(restoredBuckets).toHaveLength(2);
		expect(restoredBuckets.find((b) => b.batch === 'B1')?.quantityOnHand).toBe('3.000');
		expect(restoredBuckets.find((b) => b.batch === 'B2')?.quantityOnHand).toBe('5.000');
		expect(restoredBuckets.some((b) => b.locationId === null && b.batch === null)).toBe(false);
	});

	it('menolak stok negatif pada bucket eksplisit dan menjaga pengiriman paralel tetap aman', async () => {
		const { t, kaos, rakA, rakB } = await setupStock('so-parallel');
		await t.gateway('stock.adjust', {
			productId: kaos.id,
			qtyDelta: '2',
			reason: 'penyesuaian',
			locationId: rakA.id,
			batch: 'A1'
		});
		await t.gateway('stock.adjust', {
			productId: kaos.id,
			qtyDelta: '3',
			reason: 'penyesuaian',
			locationId: rakB.id,
			batch: 'B1'
		});

		const created = await t.gateway('sales_order.create', {
			channel: 'toko',
			buyerName: 'Dina',
			lines: [{ productId: kaos.id, qty: '4', unitPriceIdr: 20000 }]
		});
		const orderId = (
			(created as Extract<typeof created, { kind: 'executed' }>).proposal.result as {
				entityId: string;
			}
		).entityId;
		const lineId = (await t.run((db) => getSalesOrder(db, orderId)))!.lines[0].id;

		const explicitFail = await t.gateway('sales_order.ship', {
			orderId,
			lines: [{ lineId, qty: '3', locationId: rakA.id, batch: 'A1' }]
		});
		expect(explicitFail.kind).toBe('failed');

		const [r1, r2] = await Promise.allSettled([
			t.gateway('sales_order.ship', { orderId, lines: [{ lineId, qty: '4' }] }),
			t.gateway('sales_order.ship', { orderId, lines: [{ lineId, qty: '4' }] })
		]);
		const outcomes = [r1, r2].map((r) => (r.status === 'fulfilled' ? r.value.kind : 'rejected'));
		expect(outcomes.filter((k) => k === 'executed')).toHaveLength(1);
		expect(outcomes.filter((k) => k === 'failed')).toHaveLength(1);

		const [product] = (await t.run(listProducts)).filter((p) => p.id === kaos.id);
		expect(Number(product.quantityOnHand)).toBe(1);
	});

	it('menolak persetujuan R2 basi (digantikan) saat stok produk berubah sebelum disetujui', async () => {
		const { t, kaos } = await setupStock('so-stale');
		await t.gateway('stock.adjust', {
			productId: kaos.id,
			qtyDelta: '5',
			reason: 'penyesuaian'
		});
		const created = await t.gateway('sales_order.create', {
			channel: 'whatsapp',
			buyerName: 'Siti',
			lines: [{ productId: kaos.id, qty: '2', unitPriceIdr: 30000 }]
		});
		const orderId = (
			(created as Extract<typeof created, { kind: 'executed' }>).proposal.result as {
				entityId: string;
			}
		).entityId;
		const lineId = (await t.run((db) => getSalesOrder(db, orderId)))!.lines[0].id;

		const proposal = await t.gateway(
			'sales_order.ship',
			{ orderId, lines: [{ lineId, qty: '2' }] },
			{ actor: 'agent' }
		);
		expect(proposal.kind).toBe('pending');
		if (proposal.kind !== 'pending') throw new Error('harus menunggu');

		await t.gateway('stock.adjust', {
			productId: kaos.id,
			qtyDelta: '-1',
			reason: 'penyesuaian'
		});

		const decided = await t.approve(proposal.proposal.id, proposal.proposal.payloadHash);
		expect(decided.kind).toBe('rejected');
		if (decided.kind === 'rejected') expect(decided.code).toBe('stale');

		const detail = (await t.run((db) => getSalesOrder(db, orderId)))!;
		expect(detail.status).toBe('menunggu');
	});

	it('menegakkan isolasi lintas workspace (RLS) dan immutabilitas baris pesanan', async () => {
		const { t: a, kaos: kaosA } = await setupStock('so-iso-a');
		const { t: b, kaos: kaosB } = await setupStock('so-iso-b');

		const createdA = await a.gateway('sales_order.create', {
			channel: 'shopee',
			externalRef: 'SAME-REF',
			buyerName: 'Pelanggan A',
			lines: [{ productId: kaosA.id, qty: '1', unitPriceIdr: 10000 }]
		});
		const orderIdA = (
			(createdA as Extract<typeof createdA, { kind: 'executed' }>).proposal.result as {
				entityId: string;
			}
		).entityId;

		expect(await b.run(listSalesOrders)).toHaveLength(0);
		expect(await b.run((db) => getSalesOrder(db, orderIdA))).toBeNull();

		const crossStatus = await b.gateway('sales_order.set_status', {
			orderId: orderIdA,
			status: 'diproses'
		});
		expect(crossStatus.kind).toBe('rejected');
		if (crossStatus.kind === 'rejected') expect(crossStatus.code).toBe('not_found');

		const createdB = await b.gateway('sales_order.create', {
			channel: 'shopee',
			externalRef: 'SAME-REF',
			buyerName: 'Pelanggan B',
			lines: [{ productId: kaosB.id, qty: '1', unitPriceIdr: 10000 }]
		});
		expect(createdB.kind).toBe('executed');

		await expect(
			a.run((db) =>
				db.execute(sql`UPDATE sales_order_lines SET qty = 99 WHERE order_id = ${orderIdA}`)
			)
		).rejects.toThrow();

		await expect(
			a.run((db) => db.execute(sql`DELETE FROM sales_orders WHERE id = ${orderIdA}`))
		).rejects.toThrow();
	});

	it('membatasi hasil daftar pesanan dan menyaring di server menurut ref kanal, nomor, serta status', async () => {
		const { t, kaos } = await setupStock('so-filter');
		for (const [channel, ref, buyer] of [
			['shopee', 'SHP-ALPHA-1', 'Rudi'],
			['tokopedia', 'TKP-BETA-2', 'Sari'],
			['shopee', 'SHP-GAMMA-3', 'Tono']
		] as const) {
			const res = await t.gateway('sales_order.create', {
				channel,
				externalRef: ref,
				buyerName: buyer,
				lines: [{ productId: kaos.id, qty: '1', unitPriceIdr: 10000 }]
			});
			expect(res.kind).toBe('executed');
		}

		const paged = await t.run((db) => listSalesOrdersPage(db, { limit: 2 }));
		expect(paged.totalCount).toBe(3);
		expect(paged.orders.map((o) => o.number)).toEqual(['SO-0003', 'SO-0002']);

		const byRef = await t.run((db) => listSalesOrdersPage(db, { query: 'BETA-2' }));
		expect(byRef.totalCount).toBe(1);
		expect(byRef.orders[0]).toMatchObject({ number: 'SO-0002', externalRef: 'TKP-BETA-2' });

		const byNumber = await t.run((db) => listSalesOrdersPage(db, { query: 'SO-0001' }));
		expect(byNumber.totalCount).toBe(1);
		expect(byNumber.orders[0]).toMatchObject({ buyerName: 'Rudi' });

		const byChannel = await t.run((db) =>
			listSalesOrdersPage(db, { channel: 'shopee', status: 'menunggu' })
		);
		expect(byChannel.totalCount).toBe(2);
		expect(byChannel.orders.map((o) => o.externalRef)).toEqual(['SHP-GAMMA-3', 'SHP-ALPHA-1']);
	});
});
