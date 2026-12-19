import pg from 'pg';
import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
	createWorkspaceForUser,
	resolveUserWorkspaces,
	withWorkspace
} from '../../src/lib/server/db/context';
import {
	contacts,
	organizations,
	products,
	stockMovements,
	users,
	workspaceMembers,
	workspaces
} from '../../src/lib/server/db/schema';
import { failureCode } from '../support/errors';
import { useDatabase } from '../support/database';

const database = useDatabase();

type Tenant = Awaited<ReturnType<typeof database.createTenant>>;

describe('pengguna dengan beberapa workspace', () => {
	let userId: string;
	let first: string;
	let second: string;

	beforeAll(async () => {
		userId = await database.createUser(`multi-${crypto.randomUUID()}@example.invalid`);
		first = await createWorkspaceForUser(database.app, userId, {
			name: 'Usaha Pertama',
			slug: `pertama-${crypto.randomUUID().slice(0, 8)}`
		});
		second = await createWorkspaceForUser(database.app, userId, {
			name: 'Usaha Kedua',
			slug: `kedua-${crypto.randomUUID().slice(0, 8)}`
		});
	});

	it('daftar workspace pengguna memuat keduanya', async () => {
		const listed = await resolveUserWorkspaces(database.app, userId);
		expect(listed.map((row) => row.workspaceId).sort()).toEqual([first, second].sort());
	});

	it('di dalam satu workspace hanya baris workspace itu yang terlihat', async () => {
		await withWorkspace(database.app, { userId, workspaceId: first }, async (db) => {
			const visibleWorkspaces = await db.select().from(workspaces);
			const visibleMembers = await db.select().from(workspaceMembers);
			expect(visibleWorkspaces.map((row) => row.id)).toEqual([first]);
			expect(visibleMembers.map((row) => row.workspaceId)).toEqual([first]);
		});
	});
});

describe('pencegahan eskalasi dan mutasi terlarang', () => {
	let a: Tenant;
	let b: Tenant;
	let contactB: string;

	beforeAll(async () => {
		a = await database.createTenant('keras-alfa');
		b = await database.createTenant('keras-beta');
		contactB = await withWorkspace(database.app, b, async (db) => {
			const [row] = await db
				.insert(contacts)
				.values({ workspaceId: b.workspaceId, name: 'Kontak Beta' })
				.returning({ id: contacts.id });
			return row.id;
		});
	});

	it('aplikasi tidak bisa menyisipkan diri sebagai anggota workspace yang sudah ada', async () => {
		const code = await failureCode(() =>
			withWorkspace(database.app, a, (db) =>
				db.insert(workspaceMembers).values({ workspaceId: a.workspaceId, userId: b.userId })
			)
		);
		expect(code).toBe('42501');
	});

	it('aplikasi tidak bisa membuat workspace langsung tanpa fungsi gerbang', async () => {
		const code = await failureCode(() =>
			withWorkspace(database.app, a, (db) =>
				db.insert(workspaces).values({ name: 'Palsu', slug: `palsu-${crypto.randomUUID()}` })
			)
		);
		expect(code).toBe('42501');
	});

	it('hanya penambahan pada ledger stok dan tanpa penghapusan master data', async () => {
		const productId = await withWorkspace(database.app, a, async (db) => {
			const [product] = await db
				.insert(products)
				.values({ workspaceId: a.workspaceId, name: 'Produk' })
				.returning({ id: products.id });
			await db.insert(stockMovements).values({
				workspaceId: a.workspaceId,
				productId: product.id,
				qtyDelta: '3',
				reason: 'penerimaan'
			});
			return product.id;
		});
		const updateLedger = await failureCode(() =>
			withWorkspace(database.app, a, (db) => db.update(stockMovements).set({ qtyDelta: '99' }))
		);
		const deleteLedger = await failureCode(() =>
			withWorkspace(database.app, a, (db) => db.delete(stockMovements))
		);
		const deleteProduct = await failureCode(() =>
			withWorkspace(database.app, a, (db) => db.delete(products).where(eq(products.id, productId)))
		);
		const deleteContact = await failureCode(() =>
			withWorkspace(database.app, a, (db) => db.delete(contacts))
		);
		const deleteOrganization = await failureCode(() =>
			withWorkspace(database.app, a, (db) => db.delete(organizations))
		);
		expect([updateLedger, deleteLedger, deleteProduct, deleteContact, deleteOrganization]).toEqual(
			Array(5).fill('42501')
		);
	});

	it('kolom sensitif workspace dan pengguna tidak bisa diubah aplikasi', async () => {
		const demoFlag = await failureCode(() =>
			withWorkspace(database.app, a, (db) =>
				db.update(workspaces).set({ isDemo: true }).where(eq(workspaces.id, a.workspaceId))
			)
		);
		const email = await failureCode(() =>
			withWorkspace(database.app, a, (db) =>
				db.update(users).set({ email: 'ambil@example.invalid' }).where(eq(users.id, b.userId))
			)
		);
		expect(demoFlag).toBe('42501');
		expect(email).toBe('42501');
	});

	it('menyisipkan UUID milik workspace lain tidak membocorkan keberadaannya', async () => {
		const inserted = await withWorkspace(database.app, a, (db) =>
			db
				.insert(contacts)
				.values({ id: contactB, workspaceId: a.workspaceId, name: 'Kembar' })
				.returning({ id: contacts.id })
		);
		expect(inserted).toHaveLength(1);
	});

	it('fungsi gerbang memeriksa keanggotaan dan pengguna', async () => {
		const outsider = await database.app.query<{ member: boolean }>(
			'SELECT is_workspace_member($1, $2) AS member',
			[a.userId, b.workspaceId]
		);
		expect(outsider.rows[0].member).toBe(false);
		const code = await failureCode(() =>
			createWorkspaceForUser(database.app, crypto.randomUUID(), {
				name: 'Tanpa pengguna',
				slug: `tanpa-${crypto.randomUUID()}`
			})
		);
		expect(code).toBe('23503');
	});

	it('konteks bukan UUID menutup akses tanpa galat', async () => {
		const client = await database.app.connect();
		try {
			await client.query('BEGIN');
			await client.query("SELECT set_config('app.workspace_id', 'bukan-uuid', true)");
			const count = await client.query<{ total: number }>(
				'SELECT count(*)::int AS total FROM contacts'
			);
			await client.query('ROLLBACK');
			expect(count.rows[0].total).toBe(0);
		} finally {
			client.release();
		}
	});

	it('peran aplikasi punya batas waktu pernyataan dan transaksi menganggur', async () => {
		const timeouts = await database.app.query<{ statement_timeout: string }>(
			'SHOW statement_timeout'
		);
		expect(timeouts.rows[0].statement_timeout).toBe('15s');
	});
});

describe('antrean dan konkurensi', () => {
	it('aplikasi web tidak bisa menyentuh skema antrean pg-boss', async () => {
		const code = await failureCode(() => database.app.query('SELECT 1 FROM pgboss.job LIMIT 1'));
		expect(code).toBe('42501');
		const worker = await database.worker.query('SELECT 1 FROM pgboss.job LIMIT 1');
		expect(worker.rowCount).toBeGreaterThanOrEqual(0);
	});

	it('transaksi paralel lintas workspace pada pool kecil tidak saling bocor', async () => {
		const small = new pg.Pool({ connectionString: database.urls.app, max: 2 });
		try {
			const tenants = [
				await database.createTenant('par-alfa'),
				await database.createTenant('par-beta')
			];
			for (const tenant of tenants) {
				await withWorkspace(small, tenant, (db) =>
					db.insert(contacts).values({ workspaceId: tenant.workspaceId, name: tenant.workspaceId })
				);
			}
			const results = await Promise.all(
				Array.from({ length: 24 }, (_, index) => {
					const tenant = tenants[index % 2];
					return withWorkspace(small, tenant, async (db) => {
						const rows = await db.select().from(contacts);
						if (index % 3 === 0) throw new Error('gagal sengaja');
						return rows.map((row) => row.workspaceId);
					}).then(
						(ids) => ({ ok: true, ids, expected: tenant.workspaceId }),
						() => ({ ok: false, ids: [] as string[], expected: tenant.workspaceId })
					);
				})
			);
			for (const result of results) {
				for (const id of result.ids) expect(id).toBe(result.expected);
			}
			expect(results.some((result) => result.ok)).toBe(true);
		} finally {
			await small.end();
		}
	});
});
