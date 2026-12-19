import type { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWorkerBoss } from '../../scripts/lib/queue';
import { withWorkspaceAsSystem } from '../../src/lib/server/db/context';
import { contacts } from '../../src/lib/server/db/schema';
import { useDatabase } from '../support/database';

const database = useDatabase();

type Tenant = Awaited<ReturnType<typeof database.createTenant>>;
type Outcome = {
	visibleNames: string[];
	rawCount: number;
	foreignRows: number;
	foreignUpdates: number;
};

async function untilDone(read: () => unknown, timeoutMs = 20_000) {
	const started = Date.now();
	while (!read()) {
		if (Date.now() - started > timeoutMs) throw new Error('Job tidak selesai tepat waktu');
		await new Promise((resolve) => setTimeout(resolve, 100));
	}
}

describe('worker pg-boss', () => {
	let boss: PgBoss;
	let a: Tenant;
	let b: Tenant;
	let contactB: string;
	const outcomes = new Map<string, Outcome>();

	beforeAll(async () => {
		a = await database.createTenant('job-alfa');
		b = await database.createTenant('job-beta');
		await database.admin.query('INSERT INTO contacts (workspace_id, name) VALUES ($1, $2)', [
			a.workspaceId,
			'Pelanggan Alfa'
		]);
		const inserted = await database.admin.query<{ id: string }>(
			'INSERT INTO contacts (workspace_id, name) VALUES ($1, $2) RETURNING id',
			[b.workspaceId, 'Pelanggan Beta']
		);
		contactB = inserted.rows[0].id;

		boss = createWorkerBoss(database.urls.worker);
		boss.on('error', () => {});
		await boss.start();
		await boss.work(
			'tenant-work',
			{ pollingIntervalSeconds: 0.5 },
			async (jobs: Array<{ data: { workspaceId: string } }>) => {
				for (const job of jobs) {
					const { workspaceId } = job.data;
					const raw = await database.worker.query<{ total: number }>(
						'SELECT count(*)::int AS total FROM contacts'
					);
					const outcome = await withWorkspaceAsSystem(database.worker, workspaceId, async (db) => {
						const rows = await db.select({ name: contacts.name }).from(contacts);
						const foreign = await db.execute(`SELECT id FROM contacts WHERE id = '${contactB}'`);
						const foreignUpdate = await db.execute(
							`UPDATE contacts SET name = 'diubah worker' WHERE id = '${contactB}' RETURNING id`
						);
						return {
							visibleNames: rows.map((row) => row.name),
							foreignRows: foreign.rows.length,
							foreignUpdates: foreignUpdate.rows.length
						};
					});
					outcomes.set(workspaceId, { ...outcome, rawCount: raw.rows[0].total });
				}
			}
		);
	});

	afterAll(async () => {
		await boss.stop({ graceful: false });
	});

	it('worker hanya membaca dan mengubah data workspace yang ada di job', async () => {
		await boss.send('tenant-work', { workspaceId: a.workspaceId });
		await untilDone(() => outcomes.get(a.workspaceId));
		const outcome = outcomes.get(a.workspaceId)!;
		expect(outcome.visibleNames).toEqual(['Pelanggan Alfa']);
		expect(outcome.foreignRows).toBe(0);
		expect(outcome.foreignUpdates).toBe(0);

		const intact = await database.admin.query<{ name: string }>(
			'SELECT name FROM contacts WHERE id = $1',
			[contactB]
		);
		expect(intact.rows[0].name).toBe('Pelanggan Beta');
	});

	it('kueri worker tanpa pembungkus workspace tidak melihat baris apa pun', async () => {
		await boss.send('tenant-work', { workspaceId: b.workspaceId });
		await untilDone(() => outcomes.get(b.workspaceId));
		expect(outcomes.get(b.workspaceId)!.visibleNames).toEqual(['Pelanggan Beta']);
		expect(outcomes.get(b.workspaceId)!.rawCount).toBe(0);
	});
});
