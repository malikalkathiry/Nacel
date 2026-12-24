import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createWorkerBoss } from '../../scripts/lib/queue.ts';
import { enqueueRun } from '../../src/lib/server/agent/enqueue.ts';
import {
	readAutomationSettings,
	saveAutomationSettings
} from '../../src/lib/server/automation/settings.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { setAgentPaused, submitProposal } from '../../src/lib/server/gateway/service.ts';
import type { Actor } from '../../src/lib/server/gateway/types.ts';
import {
	automationLimits,
	digestQueue,
	recordDigest,
	startAutomationRuns,
	syncDigestSchedules
} from '../../worker/automation.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();
const start = () =>
	startAutomationRuns(database.worker, { ...automationLimits, globalDailyLimit: 1_000_000 });
const allOn = {
	lowStock: true,
	newOrder: true,
	newLead: true,
	postFailed: true,
	dailyDigest: true,
	weeklyDigest: false,
	digestHour: 7
};

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const user: Actor = { type: 'user', id: created.userId };
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const submit = (actor: Actor, actionType: string, params: unknown, runId?: string) =>
		run((db) =>
			submitProposal(
				db,
				{ workspaceId: created.workspaceId, actor },
				{
					actionType,
					params,
					idempotencyKey: crypto.randomUUID(),
					...(runId ? { runId } : { mode: actor.type === 'user' ? 'direct' : 'propose' })
				}
			)
		);
	const events = async () =>
		(
			await database.admin.query<{ kind: string; status: string; run_id: string | null }>(
				'SELECT kind, status, run_id FROM automation_events WHERE workspace_id = $1 ORDER BY created_at',
				[created.workspaceId]
			)
		).rows;
	const finishActiveRuns = () =>
		database.admin.query(
			"UPDATE agent_runs SET status = 'selesai', finished_at = now(), created_at = now() - interval '1 hour' WHERE workspace_id = $1",
			[created.workspaceId]
		);
	return { ...created, user, run, submit, events, finishActiveRuns };
}

describe('otomasi agen', () => {
	it('pengaturan dan kejadian tidak terlihat dari workspace lain', async () => {
		const a = await tenant('auto-a');
		const b = await tenant('auto-b');
		await a.run((db) => saveAutomationSettings(db, a.workspaceId, allOn));
		await a.submit(a.user, 'lead.create', { name: 'Lead A' });
		expect((await a.events()).map((e) => e.kind)).toEqual(['lead_baru']);

		const seenByB = await b.run(async (db) => ({
			settings: await db.execute(sql`SELECT * FROM automation_settings`),
			events: await db.execute(sql`SELECT * FROM automation_events`)
		}));
		expect(seenByB.settings.rows).toHaveLength(0);
		expect(seenByB.events.rows).toHaveLength(0);
		expect((await b.run(readAutomationSettings)).newLead).toBe(false);
		await expect(
			b.run((db) => db.execute(sql`UPDATE automation_settings SET new_lead = false`))
		).resolves.toMatchObject({ rowCount: 0 });
		await expect(
			b.run((db) =>
				db.execute(
					sql`INSERT INTO automation_events (workspace_id, kind, dedup_key) VALUES (${a.workspaceId}::uuid, 'lead_baru', 'x')`
				)
			)
		).rejects.toThrow();
	});

	it('pemicu mati tidak mencatat kejadian, dan run agen sendiri tidak memicu lead baru', async () => {
		const t = await tenant('auto-off');
		await t.submit(t.user, 'lead.create', { name: 'Tanpa otomasi' });
		await t.run((db) => saveAutomationSettings(db, t.workspaceId, allOn));
		await database.admin.query(
			"INSERT INTO leads (workspace_id, name, created_by_type) VALUES ($1, 'Dari agen', 'agent')",
			[t.workspaceId]
		);
		expect(await t.events()).toEqual([]);
	});

	it('pesanan baru dan posting gagal tercatat sekali per kejadian', async () => {
		const t = await tenant('auto-order');
		await t.run((db) => saveAutomationSettings(db, t.workspaceId, allOn));
		await database.admin.query(
			`INSERT INTO sales_orders (workspace_id, seq, number, channel, buyer_name, total_idr, created_by_type)
			 VALUES ($1, 1, 'SO-1', 'toko', 'Budi', 10000, 'user')`,
			[t.workspaceId]
		);
		const {
			rows: [post]
		} = await database.admin.query<{ id: string }>(
			"INSERT INTO social_posts (workspace_id, title, caption) VALUES ($1, 'Promo', 'Diskon') RETURNING id",
			[t.workspaceId]
		);
		const fail = () =>
			database.admin.query(
				"UPDATE social_posts SET status = 'gagal', version = version + 1 WHERE id = $1",
				[post.id]
			);
		await fail();
		await fail();
		await database.admin.query(
			"UPDATE social_posts SET status = 'menerbitkan', version = version + 1 WHERE id = $1",
			[post.id]
		);
		await fail();
		expect((await t.events()).map((e) => e.kind)).toEqual([
			'pesanan_baru',
			'posting_gagal',
			'posting_gagal'
		]);
	});

	it('stok menipis tercatat sekali per produk per hari dan satu kejadian jadi satu run', async () => {
		const t = await tenant('auto-stock');
		await t.run((db) => saveAutomationSettings(db, t.workspaceId, allOn));
		const product = await t.submit(t.user, 'product.create', { name: 'Kopi', minStock: '5' });
		if (product.kind !== 'executed') throw new Error('produk gagal dibuat');
		const { entityId: productId } = product.proposal.result as { entityId: string };
		await t.submit(t.user, 'stock.adjust', {
			productId,
			qtyDelta: '10',
			reason: 'penyesuaian'
		});
		expect(await t.events()).toEqual([]);
		for (const qty of ['-6', '-1']) {
			await t.submit(t.user, 'stock.adjust', {
				productId,
				qtyDelta: qty,
				reason: 'rusak',
				note: 'Rusak'
			});
		}
		expect(await t.events()).toEqual([{ kind: 'stok_menipis', status: 'menunggu', run_id: null }]);

		await recordDigest(database.worker, { workspaceId: t.workspaceId, kind: 'ringkasan_harian' });
		await recordDigest(database.worker, { workspaceId: t.workspaceId, kind: 'ringkasan_harian' });
		await recordDigest(database.worker, { workspaceId: t.workspaceId, kind: 'ringkasan_mingguan' });
		expect((await t.events()).map((e) => e.kind)).toEqual(['stok_menipis', 'ringkasan_harian']);

		await start();
		await start();
		const events = await t.events();
		expect(events.every((e) => e.status === 'diproses')).toBe(true);
		expect(new Set(events.map((e) => e.run_id)).size).toBe(1);

		const runs = await database.admin.query<{
			automation: boolean;
			kind: string;
			title: string;
			content: string;
		}>(
			`SELECT r.automation, t.kind, t.title, m.content FROM agent_runs r
			 JOIN agent_threads t ON t.id = r.thread_id
			 JOIN agent_messages m ON m.run_id = r.id
			 WHERE r.workspace_id = $1`,
			[t.workspaceId]
		);
		expect(runs.rows).toHaveLength(1);
		expect(runs.rows[0]).toMatchObject({ automation: true, kind: 'otomasi', title: 'Otomasi' });
		expect(runs.rows[0].content).toContain(productId);
		expect(runs.rows[0].content).toContain('ringkasan harian untuk kemarin dan hari ini');
	});

	it('run otomasi hanya mengusulkan: aksi R1 menunggu, kirim keluar ditolak', async () => {
		const t = await tenant('auto-risk');
		await t.run((db) => saveAutomationSettings(db, t.workspaceId, allOn));
		await t.submit(t.user, 'lead.create', { name: 'Calon pembeli' });
		await start();
		const [{ run_id: automationRun }] = await t.events();
		const agent = { type: 'agent' as const, id: automationRun };

		const created = await t.submit(agent, 'contact.create', { name: 'Ani' }, automationRun!);
		expect(created.kind).toBe('pending');
		expect(created.kind === 'pending' && created.proposal.riskClass).toBe('R2');

		const sent = await t.submit(
			agent,
			'gmail.send',
			{ to: 'ani@example.invalid', subject: 'Halo', body: 'Halo Ani' },
			automationRun!
		);
		expect(sent).toMatchObject({ kind: 'rejected', code: 'forbidden' });
		const whatsapp = await t.submit(
			agent,
			'whatsapp.send',
			{ toNumber: '+6281234567', message: 'Halo' },
			automationRun!
		);
		expect(whatsapp).toMatchObject({ kind: 'rejected', code: 'forbidden' });

		await t.finishActiveRuns();
		const chat = await t.run((db) =>
			enqueueRun(db, {
				workspaceId: t.workspaceId,
				userId: t.userId,
				threadId: null,
				prompt: 'Tambah kontak Budi',
				workspaceDailyLimit: 100,
				globalDailyLimit: 100000
			})
		);
		if (!chat.ok) throw new Error(chat.reason);
		const normal = await t.submit(
			{ type: 'agent', id: chat.runId },
			'contact.create',
			{ name: 'Budi' },
			chat.runId
		);
		expect(normal.kind).toBe('executed');
	});

	it('penolakan antrean membiarkan kejadian menunggu sampai bisa dijalankan', async () => {
		const t = await tenant('auto-paused');
		await t.run((db) => saveAutomationSettings(db, t.workspaceId, allOn));
		await t.run((db) => setAgentPaused(db, { workspaceId: t.workspaceId, actor: t.user }, true));
		await t.submit(t.user, 'lead.create', { name: 'Menunggu' });
		await start();
		expect(await t.events()).toEqual([{ kind: 'lead_baru', status: 'menunggu', run_id: null }]);

		await t.run((db) => setAgentPaused(db, { workspaceId: t.workspaceId, actor: t.user }, false));
		await start();
		expect((await t.events())[0].status).toBe('diproses');
	});
});

describe('jadwal ringkasan', () => {
	const boss = createWorkerBoss(database.urls.worker);
	beforeAll(async () => {
		await boss.start();
		await boss.createQueue(digestQueue);
	});
	afterAll(() => boss.stop({ graceful: false }));

	it('terdaftar per workspace dengan zona waktu workspace dan dicabut saat dimatikan', async () => {
		const t = await tenant('auto-tz');
		await database.admin.query("UPDATE workspaces SET timezone = 'Asia/Makassar' WHERE id = $1", [
			t.workspaceId
		]);
		await t.run((db) =>
			saveAutomationSettings(db, t.workspaceId, {
				...allOn,
				weeklyDigest: true,
				digestHour: 20
			})
		);
		await syncDigestSchedules(boss, database.worker);
		const mine = (await boss.getSchedules(digestQueue)).filter((s) =>
			s.key.startsWith(t.workspaceId)
		);
		expect(
			mine
				.map(({ key, cron, timezone }) => ({ key, cron, timezone }))
				.sort((x, y) => x.key.localeCompare(y.key))
		).toEqual([
			{ key: `${t.workspaceId}/harian`, cron: '0 20 * * *', timezone: 'Asia/Makassar' },
			{ key: `${t.workspaceId}/mingguan`, cron: '0 20 * * 1', timezone: 'Asia/Makassar' }
		]);

		await t.run((db) =>
			saveAutomationSettings(db, t.workspaceId, { ...allOn, dailyDigest: false })
		);
		await syncDigestSchedules(boss, database.worker);
		expect(
			(await boss.getSchedules(digestQueue)).filter((s) => s.key.startsWith(t.workspaceId))
		).toEqual([]);
	});
});

describe('antrean ringkasan', () => {
	it('dua ringkasan yang jatuh tempo bersamaan sama-sama diterima', async () => {
		const boss = createWorkerBoss(database.urls.worker);
		await boss.start();
		try {
			await boss.createQueue(digestQueue);
			const first = await boss.send(digestQueue, { workspaceId: 'a', kind: 'ringkasan_harian' });
			const second = await boss.send(digestQueue, { workspaceId: 'b', kind: 'ringkasan_mingguan' });
			expect([first, second].every((id) => typeof id === 'string')).toBe(true);
		} finally {
			await boss.stop({ graceful: false });
		}
	});
});
