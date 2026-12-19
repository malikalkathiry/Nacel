import { beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { withWorkspace } from '../../src/lib/server/db/context';
import { auditEvents, products, stockLevels, stockMovements } from '../../src/lib/server/db/schema';
import { failureCode } from '../support/errors';
import { useDatabase } from '../support/database';

const database = useDatabase();

type Tenant = Awaited<ReturnType<typeof database.createTenant>>;

async function addProductWithStock(tenant: Tenant, name: string, quantity: string) {
	return withWorkspace(database.app, tenant, async (db) => {
		const [product] = await db
			.insert(products)
			.values({ workspaceId: tenant.workspaceId, name })
			.returning({ id: products.id });
		await db.insert(stockMovements).values({
			workspaceId: tenant.workspaceId,
			productId: product.id,
			qtyDelta: quantity,
			reason: 'penerimaan'
		});
		return product.id;
	});
}

describe('view stok dan Audit', () => {
	let a: Tenant;
	let b: Tenant;
	let productA: string;

	beforeAll(async () => {
		a = await database.createTenant('view-alfa');
		b = await database.createTenant('view-beta');
		productA = await addProductWithStock(a, 'Rayon hitam', '55');
		await addProductWithStock(b, 'Katun putih', '120');
		await withWorkspace(database.app, a, (db) =>
			db.execute(
				sql`SELECT append_audit('system', NULL, 'dibatalkan', NULL, NULL, NULL, NULL, NULL)`
			)
		);
	});

	it('view stok hanya menampilkan stok workspace pemanggil', async () => {
		const levelsA = await withWorkspace(database.app, a, (db) => db.select().from(stockLevels));
		const levelsB = await withWorkspace(database.app, b, (db) => db.select().from(stockLevels));
		expect(levelsA).toHaveLength(1);
		expect(levelsA[0].productId).toBe(productA);
		expect(Number(levelsA[0].quantityOnHand)).toBe(55);
		expect(levelsB).toHaveLength(1);
		expect(Number(levelsB[0].quantityOnHand)).toBe(120);
	});

	it('semua view memakai security_invoker', async () => {
		const { rows } = await database.admin.query<{ relname: string; reloptions: string[] }>(
			`SELECT c.relname, c.reloptions FROM pg_class c
			 JOIN pg_namespace n ON n.oid = c.relnamespace
			 WHERE c.relkind = 'v' AND n.nspname = 'public'`
		);
		expect(rows.length).toBeGreaterThan(0);
		for (const row of rows) expect(row.reloptions).toContain('security_invoker=true');
	});

	it('halaman Audit tidak membocorkan peristiwa workspace lain', async () => {
		const seenByA = await withWorkspace(database.app, a, (db) => db.select().from(auditEvents));
		const seenByB = await withWorkspace(database.app, b, (db) => db.select().from(auditEvents));
		expect(seenByA).toHaveLength(1);
		expect(seenByB).toEqual([]);
	});

	it('peristiwa Audit tidak bisa ditulis untuk workspace lain', async () => {
		const code = await failureCode(() =>
			withWorkspace(database.app, b, (db) =>
				db.insert(auditEvents).values({
					workspaceId: a.workspaceId,
					seq: 2,
					actorType: 'system',
					eventType: 'palsu',
					hash: 'b'.repeat(64)
				})
			)
		);
		expect(code).toBe('42501');
	});

	it('peristiwa Audit hanya bisa ditambah, tidak diubah atau dihapus', async () => {
		const update = await failureCode(() =>
			withWorkspace(database.app, a, (db) => db.update(auditEvents).set({ eventType: 'diubah' }))
		);
		const remove = await failureCode(() =>
			withWorkspace(database.app, a, (db) => db.delete(auditEvents))
		);
		expect(update).toBe('42501');
		expect(remove).toBe('42501');
	});
});

describe('peran dan RLS', () => {
	it('peran runtime bukan superuser, tanpa BYPASSRLS, dan bukan pemilik tabel', async () => {
		const roles = await database.admin.query<{
			rolname: string;
			rolsuper: boolean;
			rolbypassrls: boolean;
			rolcreaterole: boolean;
			rolcreatedb: boolean;
		}>(
			`SELECT rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles
			 WHERE rolname IN ('nacel_app', 'nacel_worker', 'nacel_gate', 'nacel_migrator')`
		);
		expect(roles.rows).toHaveLength(4);
		for (const role of roles.rows) {
			expect(role.rolsuper).toBe(false);
			expect(role.rolbypassrls).toBe(false);
			expect(role.rolcreaterole).toBe(false);
			expect(role.rolcreatedb).toBe(false);
		}
		const owners = await database.admin.query<{ tableowner: string }>(
			"SELECT DISTINCT tableowner FROM pg_tables WHERE schemaname = 'public'"
		);
		expect(owners.rows.map((row) => row.tableowner)).toEqual(['nacel_migrator']);
		const canCreate = await database.admin.query<{ allowed: boolean }>(
			"SELECT has_schema_privilege('nacel_app', 'public', 'CREATE') AS allowed"
		);
		expect(canCreate.rows[0].allowed).toBe(false);
	});

	it('setiap tabel di skema public selain tabel identitas memakai RLS yang dipaksa dan punya kebijakan', async () => {
		const { rows } = await database.admin.query<{
			relname: string;
			relrowsecurity: boolean;
			relforcerowsecurity: boolean;
			policies: number;
		}>(
			`SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity,
			        (SELECT count(*)::int FROM pg_policies p
			          WHERE p.schemaname = 'public' AND p.tablename = c.relname) AS policies
			 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
			 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
			   AND c.relname NOT IN ('users', 'schema_migrations')`
		);
		expect(rows.length).toBeGreaterThanOrEqual(8);
		for (const row of rows) {
			expect(row.relrowsecurity, row.relname).toBe(true);
			expect(row.relforcerowsecurity, row.relname).toBe(true);
			expect(row.policies, row.relname).toBeGreaterThan(0);
		}
	});

	it('tidak ada materialized view di skema public', async () => {
		const { rows } = await database.admin.query<{ total: number }>(
			`SELECT count(*)::int AS total FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
			 WHERE n.nspname = 'public' AND c.relkind = 'm'`
		);
		expect(rows[0].total).toBe(0);
	});
});
