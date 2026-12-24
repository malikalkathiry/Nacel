import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { applyMigrations } from '../../scripts/lib/migrations.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

describe('migrasi 0055 memindahkan kontak ke tabel kanal', () => {
	const databaseName = `nacel_mig_${randomBytes(4).toString('hex')}`;
	const dbUrl = (url: string) => {
		const next = new URL(url);
		next.pathname = `/${databaseName}`;
		return next.toString();
	};

	afterAll(async () => {
		await database.admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
	});

	it('tidak gagal pada data lama dan tidak menghilangkan nomor yang bukan E.164', async () => {
		await database.admin.query(`CREATE DATABASE ${databaseName}`);
		const admin = new pg.Client({ connectionString: dbUrl(database.urls.admin) });
		const migrator = new pg.Client({ connectionString: dbUrl(database.urls.migrator) });
		await admin.connect();
		await migrator.connect();
		try {
			await admin.query(await readFile('migrations/0000_roles.sql', 'utf8'));
			await applyMigrations(migrator, { to: '0054' });

			const ws = (
				await admin.query<{ id: string }>(
					"INSERT INTO workspaces (name, slug) VALUES ('Toko Mig', 'toko-mig-55') RETURNING id"
				)
			).rows[0].id;
			const one = async (sql: string, params: unknown[]) =>
				(await admin.query<{ id: string }>(sql, params)).rows[0].id;
			const contact = (name: string, phone: string | null, email: string | null = null) =>
				one(
					'INSERT INTO contacts (workspace_id, name, phone_e164, email) VALUES ($1, $2, $3, $4) RETURNING id',
					[ws, name, phone, email]
				);
			const junk = await contact('Bu Junk', 'Kantor ext. 12');
			const local = await contact('Pak Lokal', '0812-3456-7890');
			const blank = await contact('Kosong', '   ');
			const shared = await contact('Sinta', '+6281111111111', 'Sinta@Contoh.ID');
			const twin = await contact('Sinta Kembar', '+6281111111111');
			const linked = await contact('Rudi', '+6282222222222');
			await admin.query(
				`INSERT INTO contact_identities (workspace_id, contact_id, channel, handle)
				 VALUES ($1, $2, 'whatsapp', '+6282222222222'), ($1, $2, 'shopee', 'rudi.shop')`,
				[ws, linked]
			);
			const lead = await one(
				`INSERT INTO leads (workspace_id, name, phone_e164, email, converted_contact_id)
				 VALUES ($1, 'Sinta', '+6281111111111', 'sinta@contoh.id', $2) RETURNING id`,
				[ws, shared]
			);
			const longEmail = `${'p'.repeat(200)}@contoh.id`;
			const supplier = await one(
				`INSERT INTO suppliers (workspace_id, name, phone_e164, email)
				 VALUES ($1, 'Pemasok Panjang', '+6283333333333', $2) RETURNING id`,
				[ws, longEmail]
			);
			const staff = await one(
				`INSERT INTO staff_members (workspace_id, name, phone_e164) VALUES ($1, 'Staf', '+6284444444444') RETURNING id`,
				[ws]
			);
			const order = await one(
				`INSERT INTO sales_orders (workspace_id, seq, number, channel, buyer_name, buyer_handle, total_idr)
				 VALUES ($1, 1, 'SO-0001', 'shopee', 'Rudi', 'rudi.shop', 1000) RETURNING id`,
				[ws]
			);

			await applyMigrations(migrator);

			const contactRow = async (id: string) =>
				(
					await admin.query<{ phone: string | null; version: number }>(
						'SELECT phone_e164 AS phone, version FROM contacts WHERE id = $1',
						[id]
					)
				).rows[0];
			const channels = async (column: string, id: string) =>
				(
					await admin.query<{
						channel: string;
						handle: string;
						primary: boolean;
						verified: boolean;
					}>(
						`SELECT channel, handle, is_primary AS primary, verified FROM contact_identities
						 WHERE ${column} = $1 ORDER BY channel, handle`,
						[id]
					)
				).rows;

			expect(await contactRow(junk)).toEqual({ phone: null, version: 2 });
			expect(await channels('contact_id', junk)).toEqual([
				{ channel: 'telepon', handle: 'kantor ext. 12', primary: true, verified: false }
			]);
			expect(await contactRow(local)).toEqual({ phone: '+6281234567890', version: 2 });
			expect(await channels('contact_id', local)).toEqual([
				{ channel: 'whatsapp', handle: '+6281234567890', primary: true, verified: true }
			]);
			expect(await contactRow(blank)).toEqual({ phone: null, version: 2 });
			expect(await channels('contact_id', blank)).toEqual([]);
			expect(await channels('contact_id', shared)).toEqual([
				{ channel: 'email', handle: 'sinta@contoh.id', primary: true, verified: true },
				{ channel: 'whatsapp', handle: '+6281111111111', primary: true, verified: true }
			]);
			expect(await channels('contact_id', twin)).toEqual([
				{ channel: 'whatsapp', handle: '+6281111111111', primary: true, verified: true }
			]);
			expect(await channels('contact_id', linked)).toEqual([
				{ channel: 'shopee', handle: 'rudi.shop', primary: false, verified: true },
				{ channel: 'whatsapp', handle: '+6282222222222', primary: true, verified: true }
			]);
			expect(await channels('lead_id', lead)).toHaveLength(2);
			expect(await channels('supplier_id', supplier)).toEqual([
				{ channel: 'email', handle: longEmail, primary: true, verified: true },
				{ channel: 'whatsapp', handle: '+6283333333333', primary: true, verified: true }
			]);
			expect(await channels('staff_id', staff)).toEqual([
				{ channel: 'whatsapp', handle: '+6284444444444', primary: true, verified: true }
			]);
			const orderRow = await admin.query<{ kind: string }>(
				'SELECT buyer_handle_kind AS kind FROM sales_orders WHERE id = $1',
				[order]
			);
			expect(orderRow.rows[0].kind).toBe('shopee');

			await expect(
				admin.query("UPDATE contacts SET phone_e164 = '0812' WHERE id = $1", [local])
			).rejects.toMatchObject({ code: '23514' });
			await expect(
				admin.query(
					`INSERT INTO contact_identities (workspace_id, contact_id, lead_id, channel, handle)
					 VALUES ($1, $2, $3, 'instagram', 'dua.pemilik')`,
					[ws, local, lead]
				)
			).rejects.toMatchObject({ code: '23514' });

			const rls = await admin.query<{ name: string; force: boolean }>(
				`SELECT relname AS name, relforcerowsecurity AS force FROM pg_class
				 WHERE relname IN ('contacts', 'leads', 'staff_members', 'suppliers', 'contact_identities', 'sales_orders')`
			);
			expect(rls.rows).toHaveLength(6);
			expect(rls.rows.every((row) => row.force)).toBe(true);
		} finally {
			await admin.end();
			await migrator.end();
		}
	}, 60_000);
});
