import { describe, expect, it } from 'vitest';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { formParams, normalizePhone } from '../../src/lib/server/gateway/form.ts';
import {
	listContacts,
	listLocations,
	listOrganizations,
	listProducts,
	listStockBuckets
} from '../../src/lib/server/catalog/read.ts';
import { stockMovements } from '../../src/lib/server/db/schema.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { actions as crmActions } from '../../src/routes/(app)/crm/+page.server.ts';
import { actions as organizationActions } from '../../src/routes/(app)/crm/organisasi/+page.server.ts';
import { actions as stokActions } from '../../src/routes/(app)/stok/+page.server.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const submit = (
		action: (event: never) => unknown,
		fields: Record<string, string>,
		options: { key?: string | null } = {}
	) => {
		const body = new FormData();
		for (const [name, value] of Object.entries(fields)) body.set(name, value);
		if (options.key !== null) body.set('idempotencyKey', options.key ?? crypto.randomUUID());
		const event = {
			request: new Request('http://localhost/form', { method: 'POST', body }),
			locals: {
				session: { userId: created.userId, workspaceId: created.workspaceId },
				withWorkspace: run
			}
		};
		return action(event as never) as Promise<{ done?: string; status?: number; data?: unknown }>;
	};
	return { ...created, run, submit };
}

describe('pembaca form', () => {
	it('formParams memangkas teks, membuang isian kosong, dan menerima koma desimal', () => {
		const data = new FormData();
		data.set('name', '  Kain Katun  ');
		data.set('sku', '   ');
		data.set('minStock', '2,5');
		data.set('note', 'rapi, bersih');
		expect(formParams(data)).toEqual({ name: 'Kain Katun', minStock: '2.5', note: 'rapi, bersih' });
	});

	it('normalizePhone menjadikan nomor lokal bentuk E.164', () => {
		expect(normalizePhone('0812 3456-7890')).toBe('+6281234567890');
		expect(normalizePhone('6281234567890')).toBe('+6281234567890');
		expect(normalizePhone('+62 812 3456 7890')).toBe('+6281234567890');
	});
});

describe('lokasi, batch, dan kedaluwarsa', () => {
	it('stok dipisah per lokasi dan batch, tidak boleh minus per kelompok, dan terisolasi per tenant', async () => {
		const t = await tenant('stok-lokasi');
		const other = await tenant('stok-lokasi-lain');
		await t.submit(stokActions.createLocation, { name: 'Gudang Utama' });
		const [location] = await t.run(listLocations);
		await t.submit(stokActions.createLocation, { name: 'Rak A', parentId: location.id });
		await t.submit(stokActions.createProduct, { name: 'Susu UHT' });
		const [product] = await t.run(listProducts);

		const receive = (fields: Record<string, string>) =>
			t.submit(stokActions.adjustStock, { productId: product.id, direction: 'tambah', ...fields });
		await receive({ qty: '10', locationId: location.id, batch: 'B1', expiresOn: '2020-01-31' });
		await receive({ qty: '4', batch: 'B2', expiresOn: '2099-01-31' });

		const buckets = await t.run(listStockBuckets);
		expect(buckets).toHaveLength(2);
		expect(buckets[0]).toMatchObject({
			locationId: location.id,
			batch: 'B1',
			expired: true,
			quantityOnHand: '10.000'
		});
		expect(buckets[1]).toMatchObject({ locationId: null, batch: 'B2', expired: false });
		expect((await t.run(listProducts))[0].quantityOnHand).toBe('14.000');

		const tooMuch = await t.submit(stokActions.adjustStock, {
			productId: product.id,
			direction: 'kurang',
			qty: '5',
			batch: 'B2',
			expiresOn: '2099-01-31'
		});
		expect(tooMuch.status).toBe(422);
		expect((await t.run(listProducts))[0].quantityOnHand).toBe('14.000');

		await t.submit(stokActions.adjustStock, {
			productId: product.id,
			direction: 'rusak',
			qty: '10',
			note: 'Pecah di rak',
			locationId: location.id,
			batch: 'B1',
			expiresOn: '2020-01-31'
		});
		expect(await t.run(listStockBuckets)).toHaveLength(1);

		expect(await other.run(listLocations)).toHaveLength(0);
		expect(await other.run(listStockBuckets)).toHaveLength(0);
		const foreignParent = await other.submit(stokActions.createLocation, {
			name: 'Rak Asing',
			parentId: location.id
		});
		expect(foreignParent.status).toBe(422);
		await other.submit(stokActions.createProduct, { name: 'Susu Lain' });
		const [otherProduct] = await other.run(listProducts);
		const foreign = await other.submit(stokActions.adjustStock, {
			productId: otherProduct.id,
			direction: 'tambah',
			qty: '1',
			locationId: location.id
		});
		expect(foreign.status).toBe(422);

		const bad = await t.submit(stokActions.adjustStock, {
			productId: product.id,
			direction: 'tambah',
			qty: '1',
			expiresOn: '31-01-2099'
		});
		expect(bad.status).toBe(400);
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});
});

describe('form Stok', () => {
	it('produk baru muncul dengan stok nol, penyesuaian mengubah stok, dan audit tetap utuh', async () => {
		const t = await tenant('form-stok');
		const created = await t.submit(stokActions.createProduct, {
			name: 'Kain Katun',
			unit: 'meter',
			minStock: '5,5'
		});
		expect(created.done).toContain('Kain Katun');
		let [product] = await t.run(listProducts);
		expect(product).toMatchObject({ name: 'Kain Katun', unit: 'meter', quantityOnHand: '0' });
		expect(product.minStock).toBe('5.500');

		await t.submit(stokActions.adjustStock, {
			productId: product.id,
			direction: 'tambah',
			qty: '12',
			note: 'Stok awal'
		});
		await t.submit(stokActions.adjustStock, {
			productId: product.id,
			direction: 'rusak',
			qty: '2',
			note: 'Kemasan sobek'
		});
		[product] = await t.run(listProducts);
		expect(Number(product.quantityOnHand)).toBe(10);
		const movements = await t.run((db) =>
			db.select({ note: stockMovements.note, reason: stockMovements.reason }).from(stockMovements)
		);
		expect(movements).toContainEqual({ note: 'Stok awal', reason: 'penyesuaian' });

		const tooMuch = await t.submit(stokActions.adjustStock, {
			productId: product.id,
			direction: 'kurang',
			qty: '20'
		});
		expect(tooMuch.status).toBe(422);
		[product] = await t.run(listProducts);
		expect(Number(product.quantityOnHand)).toBe(10);

		for (const sellPriceIdr of ['abc', '-5000', '12.500,50']) {
			const badPrice = await t.submit(stokActions.createProduct, {
				name: 'Harga Salah',
				sellPriceIdr
			});
			expect(badPrice).toMatchObject({ status: 400, data: { fields: ['sellPriceIdr'] } });
		}
		await t.submit(stokActions.createProduct, { name: 'Kain Satin', sku: 'KS-1' });
		const twinSku = await t.submit(stokActions.createProduct, { name: 'Kain Lain', sku: 'KS-1' });
		expect(twinSku).toMatchObject({
			status: 422,
			data: { message: 'SKU "KS-1" sudah dipakai produk "Kain Satin". Pakai SKU yang berbeda.' }
		});
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('menolak isian tidak valid dan permintaan tanpa kunci idempotensi', async () => {
		const t = await tenant('form-stok-tolak');
		expect((await t.submit(stokActions.createProduct, { sku: 'X1' })).status).toBe(400);
		expect(
			(await t.submit(stokActions.createProduct, { name: 'Tanpa kunci' }, { key: null })).status
		).toBe(400);
		expect(await t.run(listProducts)).toHaveLength(0);
	});

	it('kunci sama dengan isi sama tidak membuat produk ganda', async () => {
		const t = await tenant('form-stok-ulang');
		const key = crypto.randomUUID();
		await t.submit(stokActions.createProduct, { name: 'Benang' }, { key });
		await t.submit(stokActions.createProduct, { name: 'Benang' }, { key });
		expect(await t.run(listProducts)).toHaveLength(1);
	});
});

describe('form CRM', () => {
	it('kontak memakai nomor lokal, terhubung ke organisasi, dan terpisah antar workspace', async () => {
		const a = await tenant('form-crm-a');
		const b = await tenant('form-crm-b');
		await a.submit(organizationActions.createOrganization, {
			name: 'Toko Maju',
			industry: 'Retail'
		});
		const [organization] = await a.run(listOrganizations);
		await a.submit(crmActions.createContact, {
			name: 'Sari',
			phone: '0812 3456 7890',
			organizationId: organization.id
		});
		const [contact] = await a.run(listContacts);
		expect(contact).toMatchObject({
			name: 'Sari',
			phoneE164: '+6281234567890',
			organizationName: 'Toko Maju'
		});
		expect(await b.run(listContacts)).toHaveLength(0);
		expect(await b.run(listOrganizations)).toHaveLength(0);
		const invalid = await a.submit(crmActions.createContact, { name: 'Salah', phone: 'abc' });
		expect(invalid.status).toBe(400);
		expect(invalid.data).toMatchObject({ fields: ['phone'] });
		expect(await a.run((db) => listContacts(db, '0812 3456'))).toHaveLength(1);
	});
});
