import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	listLocations,
	listProducts,
	listStockBuckets,
	listSuppliers
} from '../../src/lib/server/catalog/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { products, stockMovements, suppliers } from '../../src/lib/server/db/schema.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import { actions as stokActions } from '../../src/routes/(app)/stok/+page.server.ts';
import { actions as pemasokActions } from '../../src/routes/(app)/stok/pemasok/+page.server.ts';
import { useDatabase } from '../support/database.ts';
import { failureCode } from '../support/errors.ts';

const database = useDatabase();

async function setupTenant(label: string) {
	const created = await database.createTenant(label);
	const user = { type: 'user' as const, id: created.userId };
	const agent = { type: 'agent' as const, id: null };
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);

	return {
		...created,
		user,
		agent,
		run,
		submit: (
			actor: typeof user | typeof agent,
			actionType: string,
			params: unknown,
			mode: 'direct' | 'propose' = actor.type === 'user' ? 'direct' : 'propose',
			key = crypto.randomUUID()
		) =>
			run((db) =>
				submitProposal(
					db,
					{ workspaceId: created.workspaceId, actor },
					{ actionType, params, idempotencyKey: key, mode }
				)
			)
	};
}

describe('impor CSV stok produk & pemasok (ledger, R1/R2, idempotensi, RLS)', () => {
	it('mengimpor produk baru dengan stok awal melalui stock_movements, lokasi/batch, skip/update R2, serta isolasi tenant', async () => {
		const a = await setupTenant('StokImp-A');
		const b = await setupTenant('StokImp-B');

		const locRes = await a.submit(a.user, 'stock_location.create', { name: 'Rak Depan' });
		expect(locRes.kind).toBe('executed');
		const [locA] = await a.run(listLocations);
		expect(locA.name).toBe('Rak Depan');

		const batchPayload = {
			duplicateMode: 'skip',
			rows: [
				{
					rowNo: 1,
					sku: 'KP-001',
					name: 'Kopi Arabika',
					unit: 'pcs',
					sellPriceIdr: 45000,
					initialStock: '20',
					minStock: '5',
					reorderQty: '10',
					locationName: 'Rak Depan',
					batch: 'B2026',
					expiresOn: '2027-06-30'
				},
				{
					rowNo: 2,
					sku: 'KP-BADLOC',
					name: 'Produk Lokasi Asing',
					unit: 'pcs',
					locationName: 'Gudang Tidak Ada'
				}
			]
		};

		const agentStockProposal = await a.submit(a.agent, 'catalog.import_products', batchPayload);
		expect(agentStockProposal.kind).toBe('pending');
		if (agentStockProposal.kind === 'pending') {
			expect(agentStockProposal.proposal.riskClass).toBe('R2');
		}

		const idempKey = crypto.randomUUID();
		const imp1 = await a.submit(
			a.user,
			'catalog.import_products',
			batchPayload,
			'direct',
			idempKey
		);
		expect(imp1.kind).toBe('executed');
		const imp1Replay = await a.submit(
			a.user,
			'catalog.import_products',
			batchPayload,
			'direct',
			idempKey
		);
		expect(imp1Replay.kind).toBe('executed');

		const prodsA = await a.run(listProducts);
		expect(prodsA).toHaveLength(1);
		expect(prodsA[0]).toMatchObject({
			sku: 'KP-001',
			name: 'Kopi Arabika',
			sellPriceIdr: 45000,
			quantityOnHand: '20.000'
		});

		const bucketsA = await a.run(listStockBuckets);
		expect(bucketsA).toHaveLength(1);
		expect(bucketsA[0]).toMatchObject({
			locationId: locA.id,
			batch: 'B2026',
			expiresOn: '2027-06-30',
			quantityOnHand: '20.000'
		});

		const movesA = await a.run((db) => db.select().from(stockMovements));
		expect(movesA).toHaveLength(1);
		expect(movesA[0].reason).toBe('penyesuaian');

		expect(await b.run(listProducts)).toHaveLength(0);

		const skipDup = await a.submit(a.user, 'catalog.import_products', {
			duplicateMode: 'skip',
			rows: [
				{ rowNo: 1, sku: 'KP-001', name: 'Jangan Ubah', unit: 'pcs', sellPriceIdr: 1000 },
				{ rowNo: 2, sku: 'TH-002', name: 'Teh Baru', unit: 'kotak', sellPriceIdr: 18000 }
			]
		});
		expect(skipDup.kind).toBe('executed');
		if (skipDup.kind === 'executed') {
			expect(
				(skipDup.proposal.result as { after: { imported: number; skipped: number } }).after
			).toMatchObject({
				imported: 1,
				skipped: 1
			});
		}

		const noSkuRows = {
			duplicateMode: 'skip',
			rows: [
				{ rowNo: 1, name: 'teh baru ', unit: 'kotak' },
				{ rowNo: 2, name: 'Gula Tanpa SKU', unit: 'kg' }
			]
		};
		await a.submit(a.user, 'catalog.import_products', noSkuRows);
		await a.submit(a.user, 'catalog.import_products', noSkuRows);
		const names = (await a.run(listProducts)).map((p) => p.name.toLowerCase());
		expect(names.filter((name) => name === 'teh baru')).toHaveLength(1);
		expect(names.filter((name) => name === 'gula tanpa sku')).toHaveLength(1);

		const fd = new FormData();
		fd.set('idempotencyKey', crypto.randomUUID());
		fd.set(
			'payload',
			JSON.stringify({
				duplicateMode: 'update',
				rows: [
					{
						rowNo: 1,
						sku: 'KP-001',
						name: 'Kopi Arabika Premium',
						unit: 'bag',
						sellPriceIdr: 52000,
						initialStock: '20',
						locationName: 'Rak Depan'
					}
				]
			})
		);
		const formRes = (await stokActions.importProducts({
			request: new Request('http://localhost/stok?/importProducts', { method: 'POST', body: fd }),
			locals: {
				session: { userId: a.userId, workspaceId: a.workspaceId },
				secureCookies: false,
				withWorkspace: a.run
			}
		} as Parameters<typeof stokActions.importProducts>[0])) as {
			done?: string;
			importSummary?: { updated: number };
		};
		expect(formRes.done).toContain('Perbarui produk Kopi Arabika Premium (KP-001)');
		expect(formRes.importSummary?.updated).toBe(1);

		const [updatedKopi] = await a.run((db) =>
			db.select().from(products).where(eq(products.sku, 'KP-001'))
		);
		expect(updatedKopi.name).toBe('Kopi Arabika Premium');
		expect(updatedKopi.sellPriceIdr).toBe(52000);

		const prodsAfterUpdate = await a.run(listProducts);
		const kopiAfterUpdate = prodsAfterUpdate.find((p) => p.sku === 'KP-001');
		expect(kopiAfterUpdate?.quantityOnHand).toBe('20.000');
		const movesAfterUpdate = await a.run((db) => db.select().from(stockMovements));
		expect(movesAfterUpdate).toHaveLength(1);

		expect((await a.run(verifyAuditChain)).valid).toBe(true);
	});

	it('mengimpor pemasok baru (R1) dan pembaruan pemasok duplikat (R2) dengan GRANT sempit', async () => {
		const a = await setupTenant('SupImp-A');
		const b = await setupTenant('SupImp-B');

		const r1Prop = await a.submit(a.agent, 'catalog.import_suppliers', {
			duplicateMode: 'skip',
			rows: [
				{
					rowNo: 1,
					name: 'PT Sumber Kopi',
					phoneE164: '+6281234567890',
					email: 'order@sumberkopi.id',
					leadTimeDays: 3
				}
			]
		});
		expect(r1Prop.kind).toBe('executed');
		if (r1Prop.kind === 'executed') {
			expect(r1Prop.proposal.riskClass).toBe('R1');
		}

		expect(await b.run(listSuppliers)).toHaveLength(0);

		const r2Prop = await a.submit(a.agent, 'catalog.import_suppliers', {
			duplicateMode: 'update',
			rows: [
				{
					rowNo: 1,
					name: 'PT Sumber Kopi',
					email: 'baru@sumberkopi.id',
					leadTimeDays: 5
				}
			]
		});
		expect(r2Prop.kind).toBe('pending');
		if (r2Prop.kind === 'pending') {
			expect(r2Prop.proposal.riskClass).toBe('R2');
		}

		const fd = new FormData();
		fd.set('idempotencyKey', crypto.randomUUID());
		fd.set(
			'payload',
			JSON.stringify({
				duplicateMode: 'update',
				rows: [
					{
						rowNo: 1,
						name: 'PT Sumber Kopi',
						email: 'resmi@sumberkopi.id',
						leadTimeDays: 4
					},
					{
						rowNo: 2,
						name: 'CV Teh Nusantara',
						phoneE164: '+628198765432'
					}
				]
			})
		);
		const supFormRes = (await pemasokActions.importSuppliers({
			request: new Request('http://localhost/stok/pemasok?/importSuppliers', {
				method: 'POST',
				body: fd
			}),
			locals: {
				session: { userId: a.userId, workspaceId: a.workspaceId },
				secureCookies: false,
				withWorkspace: a.run
			}
		} as Parameters<typeof pemasokActions.importSuppliers>[0])) as {
			done?: string;
			importSummary?: { imported: number; updated: number };
		};
		expect(supFormRes.importSummary).toMatchObject({ imported: 1, updated: 1 });

		const supsA = await a.run(listSuppliers);
		expect(supsA).toHaveLength(2);
		const sumber = supsA.find((s) => s.name === 'PT Sumber Kopi');
		expect(sumber?.email).toBe('resmi@sumberkopi.id');
		expect(sumber?.leadTimeDays).toBe(4);

		const nameUpdateErr = await failureCode(() =>
			a.run((db) =>
				db
					.update(suppliers)
					.set({ name: 'Ubah Nama Terlarang' })
					.where(sql`true`)
			)
		);
		expect(nameUpdateErr).toBe('42501');
	});
});
