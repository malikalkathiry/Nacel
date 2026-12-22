import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { contacts, leads, salesOrders, socialPosts } from '../../src/lib/server/db/schema.ts';
import { dashboardSummary } from '../../src/lib/server/dashboard/read.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());

describe('dashboard summary', () => {
	it('is empty for a new workspace', async () => {
		const tenant = await database.createTenant('dash-empty');
		const summary = await withWorkspace(database.app, tenant, (db) =>
			dashboardSummary(db, today, 30)
		);
		expect(summary.salesByDay).toHaveLength(30);
		expect(summary.salesByDay.every((day) => day.totalIdr === 0)).toBe(true);
		expect(summary).toMatchObject({
			salesOrderCount: 0,
			salesTotalIdr: 0,
			salesOpenCount: 0,
			cashBalanceIdr: 0,
			cashAccountCount: 0,
			cashUncategorizedCount: 0,
			pendingApprovals: 0,
			scheduledPostCount: 0,
			draftPostCount: 0
		});
	});

	it('counts only the own workspace and skips cancelled orders', async () => {
		const first = await database.createTenant('dash-a');
		const second = await database.createTenant('dash-b');
		await withWorkspace(database.app, first, async (db) => {
			await db.insert(salesOrders).values([
				{
					workspaceId: first.workspaceId,
					seq: 1,
					number: 'SO-1',
					channel: 'toko',
					buyerName: 'Budi',
					totalIdr: 150000,
					status: 'menunggu'
				},
				{
					workspaceId: first.workspaceId,
					seq: 2,
					number: 'SO-2',
					channel: 'toko',
					buyerName: 'Sari',
					totalIdr: 900000,
					status: 'dibatalkan'
				},
				{
					workspaceId: first.workspaceId,
					seq: 3,
					number: 'SO-3',
					channel: 'toko',
					buyerName: 'Besok',
					totalIdr: 70000,
					status: 'menunggu',
					orderedOn: sql`(${today}::date + 1)`
				}
			]);
			await db.insert(socialPosts).values({
				workspaceId: first.workspaceId,
				title: 'Promo',
				caption: 'Diskon akhir tahun',
				status: 'draf'
			});
			const [contact] = await db
				.insert(contacts)
				.values({ workspaceId: first.workspaceId, name: 'Rina' })
				.returning({ id: contacts.id });
			await db.insert(leads).values([
				{ workspaceId: first.workspaceId, name: 'Rina', convertedContactId: contact.id },
				{ workspaceId: first.workspaceId, name: 'Doni', status: 'dihubungi' }
			]);
		});

		const own = await withWorkspace(database.app, first, (db) => dashboardSummary(db, today, 30));
		expect(own).toMatchObject({
			salesOrderCount: 1,
			salesTotalIdr: 150000,
			salesOpenCount: 2,
			draftPostCount: 1,
			contactCount: 1,
			openLeadCount: 1
		});
		expect(own.salesByDay.at(-1)).toEqual({ date: today, totalIdr: 150000 });
		const week = await withWorkspace(database.app, first, (db) => dashboardSummary(db, today, 7));
		expect(week.salesByDay).toHaveLength(7);
		const other = await withWorkspace(database.app, second, (db) =>
			dashboardSummary(db, today, 30)
		);
		expect(other.salesOrderCount).toBe(0);
		expect(other.draftPostCount).toBe(0);
	});
});

describe('workspace_today', () => {
	it.each(['Pacific/Kiritimati', 'Pacific/Pago_Pago'])(
		'mengikuti zona waktu workspace %s, bukan zona koneksi DB',
		async (zone) => {
			const tenant = await database.createTenant(`today-${zone.slice(8, 12)}`);
			await database.admin.query('UPDATE workspaces SET timezone = $1 WHERE id = $2', [
				zone,
				tenant.workspaceId
			]);
			const expected = await database.admin.query<{ today: string }>(
				'SELECT (now() AT TIME ZONE $1)::date::text AS today',
				[zone]
			);
			const actual = await withWorkspace(database.app, tenant, (db) =>
				db.execute<{ today: string }>(sql`SELECT workspace_today()::text AS today`)
			);
			expect(actual.rows[0].today).toBe(expected.rows[0].today);
		}
	);
});
