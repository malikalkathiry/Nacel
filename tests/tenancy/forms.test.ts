import { describe, expect, it } from 'vitest';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { formParams, normalizePhone } from '../../src/lib/server/gateway/form.ts';
import {
	listContacts,
	listOrganizations,
	listProducts
} from '../../src/lib/server/catalog/read.ts';
import { stockMovements } from '../../src/lib/server/db/schema.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { actions as crmActions } from '../../src/routes/(app)/crm/+page.server.ts';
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
			qty: '2'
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
		await a.submit(crmActions.createOrganization, { name: 'Toko Maju', industry: 'Retail' });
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
	});
});
