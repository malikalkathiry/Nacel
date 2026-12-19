import { beforeAll, describe, expect, it } from 'vitest';
import { withWorkspace } from '../../src/lib/server/db/context';
import { contacts, organizations, products, stockMovements } from '../../src/lib/server/db/schema';
import { failureCode } from '../support/errors';
import { useDatabase } from '../support/database';

const database = useDatabase();

type Tenant = Awaited<ReturnType<typeof database.createTenant>>;

describe('kunci asing gabungan antar workspace', () => {
	let a: Tenant;
	let b: Tenant;
	let organizationB: string;
	let productB: string;
	let organizationA: string;

	beforeAll(async () => {
		a = await database.createTenant('fk-alfa');
		b = await database.createTenant('fk-beta');
		organizationB = await withWorkspace(database.app, b, async (db) => {
			const [row] = await db
				.insert(organizations)
				.values({ workspaceId: b.workspaceId, name: 'Organisasi Beta' })
				.returning({ id: organizations.id });
			return row.id;
		});
		productB = await withWorkspace(database.app, b, async (db) => {
			const [row] = await db
				.insert(products)
				.values({ workspaceId: b.workspaceId, name: 'Produk Beta' })
				.returning({ id: products.id });
			return row.id;
		});
		organizationA = await withWorkspace(database.app, a, async (db) => {
			const [row] = await db
				.insert(organizations)
				.values({ workspaceId: a.workspaceId, name: 'Organisasi Alfa' })
				.returning({ id: organizations.id });
			return row.id;
		});
	});

	it('kontak tidak bisa mengacu organisasi milik workspace lain', async () => {
		const code = await failureCode(() =>
			withWorkspace(database.app, a, (db) =>
				db
					.insert(contacts)
					.values({ workspaceId: a.workspaceId, name: 'Kontak', organizationId: organizationB })
			)
		);
		expect(code).toBe('23503');
	});

	it('pergerakan stok tidak bisa mengacu produk milik workspace lain', async () => {
		const code = await failureCode(() =>
			withWorkspace(database.app, a, (db) =>
				db.insert(stockMovements).values({
					workspaceId: a.workspaceId,
					productId: productB,
					qtyDelta: '5',
					reason: 'penerimaan'
				})
			)
		);
		expect(code).toBe('23503');
	});

	it('acuan di dalam workspace yang sama diterima', async () => {
		const rows = await withWorkspace(database.app, a, (db) =>
			db
				.insert(contacts)
				.values({ workspaceId: a.workspaceId, name: 'Kontak sah', organizationId: organizationA })
				.returning({ id: contacts.id })
		);
		expect(rows).toHaveLength(1);
	});
});
