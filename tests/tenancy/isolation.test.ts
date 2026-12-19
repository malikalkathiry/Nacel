import { eq } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import {
	resolveUserWorkspaces,
	WorkspaceAccessError,
	withWorkspace
} from '../../src/lib/server/db/context';
import { contacts, workspaces } from '../../src/lib/server/db/schema';
import { failureCode } from '../support/errors';
import { useDatabase } from '../support/database';

const database = useDatabase();

type Tenant = Awaited<ReturnType<typeof database.createTenant>>;

async function addContact(tenant: Tenant, name: string) {
	return withWorkspace(database.app, tenant, async (db) => {
		const [row] = await db
			.insert(contacts)
			.values({ workspaceId: tenant.workspaceId, name })
			.returning();
		return row;
	});
}

describe('isolasi antar workspace', () => {
	let a: Tenant;
	let b: Tenant;
	let contactA: Awaited<ReturnType<typeof addContact>>;
	let contactB: Awaited<ReturnType<typeof addContact>>;

	beforeAll(async () => {
		a = await database.createTenant('alfa');
		b = await database.createTenant('beta');
		contactA = await addContact(a, 'Pelanggan Alfa');
		contactB = await addContact(b, 'Pelanggan Beta');
	});

	it('dua pengguna membuat dua workspace dan masing-masing hanya melihat miliknya', async () => {
		const seenByA = await resolveUserWorkspaces(database.app, a.userId);
		const seenByB = await resolveUserWorkspaces(database.app, b.userId);
		expect(seenByA.map((row) => row.workspaceId)).toEqual([a.workspaceId]);
		expect(seenByB.map((row) => row.workspaceId)).toEqual([b.workspaceId]);

		const contactsA = await withWorkspace(database.app, a, (db) => db.select().from(contacts));
		const contactsB = await withWorkspace(database.app, b, (db) => db.select().from(contacts));
		expect(contactsA.map((row) => row.id)).toEqual([contactA.id]);
		expect(contactsB.map((row) => row.id)).toEqual([contactB.id]);
	});

	it('akses memakai UUID milik workspace lain tidak menemukan apa pun', async () => {
		await withWorkspace(database.app, a, async (db) => {
			expect(await db.select().from(contacts).where(eq(contacts.id, contactB.id))).toEqual([]);
			expect(
				await db
					.update(contacts)
					.set({ name: 'diubah' })
					.where(eq(contacts.id, contactB.id))
					.returning()
			).toEqual([]);
			expect(await db.select().from(workspaces).where(eq(workspaces.id, b.workspaceId))).toEqual(
				[]
			);
		});
		const intact = await database.admin.query<{ name: string }>(
			'SELECT name FROM contacts WHERE id = $1',
			[contactB.id]
		);
		expect(intact.rows[0].name).toBe('Pelanggan Beta');
	});

	it('menulis baris untuk workspace lain ditolak RLS', async () => {
		const code = await failureCode(() =>
			withWorkspace(database.app, a, (db) =>
				db.insert(contacts).values({ workspaceId: b.workspaceId, name: 'Selundupan' })
			)
		);
		expect(code).toBe('42501');
	});

	it('pengguna yang bukan anggota ditolak masuk ke workspace', async () => {
		await expect(
			withWorkspace(database.app, { userId: a.userId, workspaceId: b.workspaceId }, () =>
				Promise.resolve('masuk')
			)
		).rejects.toBeInstanceOf(WorkspaceAccessError);
	});

	it('tanpa konteks workspace tidak ada baris yang terlihat dan tidak ada galat', async () => {
		const total = await database.admin.query<{ total: number }>(
			'SELECT count(*)::int AS total FROM contacts'
		);
		expect(total.rows[0].total).toBeGreaterThanOrEqual(2);
		const visible = await database.app.query<{ total: number }>(
			'SELECT count(*)::int AS total FROM contacts'
		);
		expect(visible.rows[0].total).toBe(0);
	});

	it('identitas workspace yang bukan UUID ditolak sebelum menyentuh basis data', async () => {
		await expect(
			withWorkspace(database.app, { userId: a.userId, workspaceId: 'bukan-uuid' }, () =>
				Promise.resolve('masuk')
			)
		).rejects.toThrow();
	});
});
