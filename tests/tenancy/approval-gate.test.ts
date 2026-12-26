import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { enqueueRun } from '../../src/lib/server/agent/enqueue.ts';
import { maxR1WritesPerRun } from '../../src/lib/server/agent/limits.ts';
import { hashRunToken, newRunToken } from '../../src/lib/server/agent/run-token.ts';
import { callTool } from '../../src/lib/server/agent/tool-call.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { attachFiles } from '../../src/lib/server/agent/attachments.ts';
import { maxAutoBulkRows, taintedVerbPattern } from '../../src/lib/server/gateway/agent-risk.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { approvalsOverview, pendingApprovalCount } from '../../src/lib/server/gateway/read.ts';
import { registeredActionTypes } from '../../src/lib/server/gateway/registry.ts';
import {
	decideProposal,
	retryProposal,
	setAgentPaused,
	submitProposal
} from '../../src/lib/server/gateway/service.ts';
import type { Actor, GatewayOutcome } from '../../src/lib/server/gateway/types.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();
const limits = { workspaceDailyLimit: 100, globalDailyLimit: 100000 };

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const user: Actor = { type: 'user', id: created.userId };
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const context = (actor: Actor) => ({ workspaceId: created.workspaceId, actor });

	const startRun = async (threadId: string | null = null) => {
		const queued = await run((db) =>
			enqueueRun(db, {
				workspaceId: created.workspaceId,
				userId: created.userId,
				threadId,
				prompt: 'Tolong rapikan data',
				...limits
			})
		);
		if (!queued.ok) throw new Error(`enqueue ditolak: ${queued.reason}`);
		const token = newRunToken();
		await database.worker.query('SELECT * FROM claim_agent_run($1, $2, $3, 180)', [
			queued.runId,
			'w1',
			hashRunToken(token)
		]);
		return { runId: queued.runId, threadId: queued.threadId, token };
	};
	const finishRun = (runId: string) =>
		database.worker.query('SELECT finish_agent_run($1, $2, $3, NULL, $4, 1, 1)', [
			runId,
			'w1',
			'selesai',
			'ok'
		]);

	const submit = (
		actor: Actor,
		actionType: string,
		params: unknown,
		options: { runId?: string; mode?: 'propose' | 'direct' } = {}
	) =>
		run((db) =>
			submitProposal(db, context(actor), {
				actionType,
				params,
				idempotencyKey: crypto.randomUUID(),
				...options
			})
		);
	const asAgent = (runId: string | undefined, actionType: string, params: unknown) =>
		submit({ type: 'agent', id: runId ?? null }, actionType, params, { runId });
	const asUser = (actionType: string, params: unknown) =>
		submit(user, actionType, params, { mode: 'direct' });

	const entity = async (actionType: string, params: unknown) => {
		const outcome = await asUser(actionType, params);
		if (outcome.kind !== 'executed') throw new Error(`fixture gagal: ${JSON.stringify(outcome)}`);
		return outcome.proposal.result as { entityId: string };
	};
	const makeStaff = async (name = 'Sari') => (await entity('staff.create', { name })).entityId;
	const makeContact = async (name = 'Budi') => (await entity('contact.create', { name })).entityId;
	const makeAccount = async (name = 'Kas kecil') =>
		(await entity('cash_account.create', { name, accountType: 'kas' })).entityId;
	const makeProduct = async (name = 'Kopi') => (await entity('product.create', { name })).entityId;

	return {
		...created,
		user,
		run,
		context,
		startRun,
		finishRun,
		submit,
		asAgent,
		asUser,
		makeStaff,
		makeContact,
		makeAccount,
		makeProduct,
		chain: () => run((db) => verifyAuditChain(db)),
		overview: () => run(approvalsOverview),
		count: () => run(pendingApprovalCount),
		tool: (token: string, name: string, body: unknown = {}) =>
			callTool(database.app, { token, tool: name, body })
	};
}

type T = Awaited<ReturnType<typeof tenant>>;

function expectPending(outcome: GatewayOutcome) {
	expect(outcome.kind).toBe('pending');
	const { proposal } = outcome as Extract<GatewayOutcome, { kind: 'pending' }>;
	expect(proposal.riskClass).toBe('R2');
	return proposal;
}

const importRows = (count: number) =>
	Array.from({ length: count }, (_, index) => ({
		rowNo: index + 1,
		sku: `SKU-${index + 1}`,
		name: `Barang ${index + 1}`,
		unit: 'pcs',
		sellPriceIdr: 1000
	}));

async function expireProposal(t: T, proposalId: string) {
	await database.admin.query(
		"UPDATE proposals SET expires_at = now() - interval '1 hour', created_at = now() - interval '25 hours' WHERE id = $1",
		[proposalId]
	);
	return t;
}

describe('A4: agen mengusulkan arsip', () => {
	it('arsip produk massal, staf dan rekening menunggu persetujuan; pemilik langsung tetap R1', async () => {
		const t = await tenant('a4');
		const { runId } = await t.startRun();
		const product = await t.makeProduct();
		const staff = await t.makeStaff();
		const account = await t.makeAccount();

		const archiveProducts = await t.asAgent(runId, 'catalog.archive_products', {
			productIds: [product]
		});
		const proposal = expectPending(archiveProducts);
		expect(proposal.impacts.at(-1)).toMatch(/kamu yang memutuskan/);
		expectPending(await t.asAgent(runId, 'staff.archive', { staffId: staff, version: 1 }));
		expectPending(await t.asAgent(runId, 'cash_account.archive', { accountId: account }));

		const direct = await t.asUser('staff.archive', { staffId: staff, version: 1 });
		expect(direct.kind).toBe('executed');
		expect((direct as { proposal: { riskClass: string } }).proposal.riskClass).toBe('R1');
	});

	it('aksi R1 lain dari agen tetap jalan otomatis', async () => {
		const t = await tenant('a4-keep');
		const { runId } = await t.startRun();
		expect((await t.asAgent(runId, 'contact.create', { name: 'Ani' })).kind).toBe('executed');
		expect((await t.asAgent(runId, 'staff.create', { name: 'Rudi' })).kind).toBe('executed');
	});
});

describe('batas baris aksi otomatis', () => {
	it('impor produk sampai 10 baris jalan otomatis, 11 baris menunggu persetujuan', async () => {
		const t = await tenant('bulk');
		const { runId } = await t.startRun();
		const ok = await t.asAgent(runId, 'catalog.import_products', {
			duplicateMode: 'skip',
			rows: importRows(maxAutoBulkRows)
		});
		expect(ok.kind).toBe('executed');
		const over = await t.asAgent(runId, 'catalog.import_products', {
			duplicateMode: 'skip',
			rows: importRows(maxAutoBulkRows + 1).map((row) => ({ ...row, sku: `B-${row.sku}` }))
		});
		const proposal = expectPending(over);
		expect(proposal.impacts.at(-1)).toMatch(/Lebih dari 10 baris/);
	});

	it('pemilik mengimpor lebih dari 10 baris langsung tanpa persetujuan', async () => {
		const t = await tenant('bulk-owner');
		const outcome = await t.asUser('catalog.import_products', {
			duplicateMode: 'skip',
			rows: importRows(maxAutoBulkRows + 5)
		});
		expect(outcome.kind).toBe('executed');
	});
});

describe('A5: run yang membaca konten luar', () => {
	it('list_emails menandai run walau Gmail belum terhubung', async () => {
		const t = await tenant('taint-tool');
		const { runId, token } = await t.startRun();
		const before = await t.run((db) =>
			db.execute<{ tainted_at: string | null }>(
				sql`SELECT tainted_at FROM agent_runs WHERE id = ${runId}::uuid`
			)
		);
		expect(before.rows[0].tainted_at).toBeNull();
		const result = await t.tool(token, 'list_emails');
		expect(result.status).toBe(200);
		const after = await t.run((db) =>
			db.execute<{ tainted_at: string | null }>(
				sql`SELECT tainted_at FROM agent_runs WHERE id = ${runId}::uuid`
			)
		);
		expect(after.rows[0].tainted_at).not.toBeNull();
	});

	it('di run tercemar arsip, batal, lepas, ubah status dan impor jadi R2; buat dan ubah satu data tetap R1', async () => {
		const t = await tenant('taint-gate');
		const clean = await t.startRun();
		const contact = await t.makeContact('Dewi');
		const archived = await t.asAgent(clean.runId, 'contact.archive', {
			contactId: contact,
			version: 1
		});
		expect(archived.kind).toBe('executed');
		await t.finishRun(clean.runId);

		const tainted = await t.startRun();
		await t.tool(tainted.token, 'list_emails');
		const other = await t.makeContact('Eka');
		const blocked = expectPending(
			await t.asAgent(tainted.runId, 'contact.archive', { contactId: other, version: 1 })
		);
		expect(blocked.impacts.at(-1)).toMatch(/membaca email atau lampiran/);
		expectPending(
			await t.asAgent(tainted.runId, 'catalog.import_products', {
				duplicateMode: 'skip',
				rows: importRows(2)
			})
		);
		expect((await t.asAgent(tainted.runId, 'contact.create', { name: 'Fani' })).kind).toBe(
			'executed'
		);
		expect(
			(
				await t.asAgent(tainted.runId, 'contact.update', {
					contactId: other,
					version: 1,
					name: 'Eka Baru'
				})
			).kind
		).toBe('executed');
	});

	it('lampiran CSV, teks, atau foto menandai run', async () => {
		const t = await tenant('taint-file');
		const withCsv = await t.run(async (db) => {
			const queued = await enqueueRun(db, {
				workspaceId: t.workspaceId,
				userId: t.userId,
				threadId: null,
				prompt: 'Cek berkas',
				...limits
			});
			if (!queued.ok) throw new Error('enqueue ditolak');
			await attachFiles(db, queued.runId, [
				{ name: 'data.csv', mime: 'text/csv', bytes: Buffer.from('a,b\n1,2\n') }
			]);
			return queued.runId;
		});
		const contactA = await t.makeContact('Gita');
		expectPending(await t.asAgent(withCsv, 'contact.archive', { contactId: contactA, version: 1 }));
		await t.run((db) => db.execute(sql`SELECT cancel_workspace_agent_runs()`));

		const withPhoto = await t.run(async (db) => {
			const queued = await enqueueRun(db, {
				workspaceId: t.workspaceId,
				userId: t.userId,
				threadId: null,
				prompt: 'Cek foto',
				...limits
			});
			if (!queued.ok) throw new Error('enqueue ditolak');
			await attachFiles(db, queued.runId, [
				{
					name: 'a.png',
					mime: 'image/png',
					bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
				}
			]);
			return queued.runId;
		});
		const contactB = await t.makeContact('Hadi');
		expectPending(
			await t.asAgent(withPhoto, 'contact.archive', { contactId: contactB, version: 1 })
		);
	});

	it('run baru di percakapan yang sama tetap tercemar, percakapan baru bersih', async () => {
		const t = await tenant('taint-thread');
		const first = await t.startRun();
		await t.tool(first.token, 'list_emails');
		await t.finishRun(first.runId);

		const sameThread = await t.startRun(first.threadId);
		const contactA = await t.makeContact('Ira');
		expectPending(
			await t.asAgent(sameThread.runId, 'contact.archive', { contactId: contactA, version: 1 })
		);
		await t.finishRun(sameThread.runId);

		const freshThread = await t.startRun();
		const contactB = await t.makeContact('Joko');
		expect(
			(await t.asAgent(freshThread.runId, 'contact.archive', { contactId: contactB, version: 1 }))
				.kind
		).toBe('executed');
	});

	it('batas aksi otomatis per run dihitung di gerbang; ulangan kunci yang sama tidak dihitung', async () => {
		const t = await tenant('r1-cap');
		const { runId } = await t.startRun();
		const send = (name: string, idempotencyKey: string) =>
			t.run((db) =>
				submitProposal(db, t.context({ type: 'agent', id: runId }), {
					actionType: 'contact.create',
					params: { name },
					idempotencyKey,
					runId
				})
			);
		for (let index = 0; index < maxR1WritesPerRun; index++) {
			expect((await send(`Kontak ${index}`, `cap-key-${index}`)).kind).toBe('executed');
		}
		const refused = await send('Kontak berlebih', 'cap-key-extra');
		expect(refused).toMatchObject({ kind: 'rejected', code: 'forbidden' });
		expect((refused as { message: string }).message).toMatch(/Batas aksi otomatis/);
		const replay = await send(
			`Kontak ${maxR1WritesPerRun - 1}`,
			`cap-key-${maxR1WritesPerRun - 1}`
		);
		expect(replay.kind).toBe('executed');
	});

	it('daftar aksi yang terkena aturan kata kerja tidak bergeser diam-diam', () => {
		expect(
			registeredActionTypes()
				.filter((type) => taintedVerbPattern.test(type))
				.sort()
		).toEqual(
			[
				'cash_account.archive',
				'cash_category.archive',
				'cash_import.cancel',
				'cash_reconciliation.cancel',
				'catalog.archive_products',
				'catalog.import_products',
				'catalog.import_suppliers',
				'contact.archive',
				'contact_identity.unlink',
				'crm_conversation.set_status',
				'crm_task.set_status',
				'lead.set_status',
				'organization.archive',
				'product.archive',
				'sales_import.cancel',
				'sales_order.set_status',
				'shift.remove',
				'shift_type.archive',
				'social_channel.remove',
				'social_channel.set_status',
				'social_post.cancel',
				'staff.archive',
				'studio.delete_design'
			].sort()
		);
	});
});

describe('C1: usulan kedaluwarsa', () => {
	it('disapu ke kedaluwarsa dengan jejak audit, muncul di keputusan terakhir, rantai tetap sah', async () => {
		const t = await tenant('sweep');
		const other = await tenant('sweep-other');
		const { runId } = await t.startRun();
		const staff = await t.makeStaff('Joko');
		const waiting = expectPending(
			await t.asAgent(runId, 'staff.archive', { staffId: staff, version: 1 })
		);
		const otherStaff = await other.makeStaff('Kiki');
		const otherRun = await other.startRun();
		const otherWaiting = expectPending(
			await other.asAgent(otherRun.runId, 'staff.archive', { staffId: otherStaff, version: 1 })
		);
		await expireProposal(t, waiting.id);
		expect(await t.count()).toBe(0);
		expect(await other.count()).toBe(1);

		const swept = await database.worker.query<{ swept: number }>(
			'SELECT sweep_expired_proposals() AS swept'
		);
		expect(swept.rows[0].swept).toBe(1);

		const overview = await t.overview();
		expect(overview.pending).toHaveLength(0);
		expect(overview.recent).toContainEqual(
			expect.objectContaining({ id: waiting.id, status: 'kedaluwarsa' })
		);
		const events = await database.admin.query(
			"SELECT actor_type, event_type FROM audit_events WHERE proposal_id = $1 AND event_type = 'kedaluwarsa'",
			[waiting.id]
		);
		expect(events.rows).toEqual([{ actor_type: 'system', event_type: 'kedaluwarsa' }]);
		expect(await t.chain()).toMatchObject({ valid: true });
		expect(await other.chain()).toMatchObject({ valid: true });
		expect((await other.overview()).pending.map((row) => row.id)).toEqual([otherWaiting.id]);

		const again = await database.worker.query<{ swept: number }>(
			'SELECT sweep_expired_proposals() AS swept'
		);
		expect(again.rows[0].swept).toBe(0);
	});

	it('usulan lewat waktu yang belum disapu tetap tampil sebagai kedaluwarsa', async () => {
		const t = await tenant('sweep-asleep');
		const { runId } = await t.startRun();
		const staff = await t.makeStaff('Nana');
		const waiting = expectPending(
			await t.asAgent(runId, 'staff.archive', { staffId: staff, version: 1 })
		);
		await expireProposal(t, waiting.id);

		const overview = await t.overview();
		expect(overview.pending).toHaveLength(0);
		expect(overview.recent).toContainEqual(
			expect.objectContaining({ id: waiting.id, status: 'kedaluwarsa' })
		);
		expect(overview.recent.every((row) => row.updatedAt instanceof Date)).toBe(true);
	});

	it('hanya fungsi sapu yang boleh dipakai worker, bukan aplikasi', async () => {
		await expect(database.app.query('SELECT sweep_expired_proposals()')).rejects.toThrow();
	});
});

describe('C2: usulan macet di disetujui', () => {
	async function approveWithoutExecuting(t: T, runId: string) {
		const staff = await t.makeStaff('Lina');
		const pending = expectPending(
			await t.asAgent(runId, 'staff.archive', { staffId: staff, version: 1 })
		);
		const decided = await t.run((db) =>
			decideProposal(db, t.context(t.user), {
				proposalId: pending.id,
				decision: 'setuju',
				payloadHash: pending.payloadHash
			})
		);
		expect(decided.kind).toBe('approved');
		await database.admin.query(
			"UPDATE proposals SET updated_at = now() - interval '5 minutes' WHERE id = $1",
			[pending.id]
		);
		return { staff, proposalId: pending.id };
	}

	it('tampil di Persetujuan dan di hitungan, lalu bisa dijalankan ulang', async () => {
		const t = await tenant('stuck');
		const { runId } = await t.startRun();
		const { proposalId } = await approveWithoutExecuting(t, runId);

		const overview = await t.overview();
		expect(overview.stuck.map((row) => row.id)).toEqual([proposalId]);
		expect(overview.stuck[0]).toMatchObject({ actionType: 'staff.archive' });
		expect(await t.count()).toBe(1);

		const retried = await t.run((db) => retryProposal(db, t.context(t.user), proposalId));
		expect(retried.kind).toBe('executed');
		expect((await t.overview()).stuck).toHaveLength(0);
		expect(await t.count()).toBe(0);

		const again = await t.run((db) => retryProposal(db, t.context(t.user), proposalId));
		expect(again).toMatchObject({ kind: 'rejected', code: 'bad_state' });
		expect(await t.chain()).toMatchObject({ valid: true });
	});

	it('baru disetujui tidak dianggap macet', async () => {
		const t = await tenant('stuck-fresh');
		const { runId } = await t.startRun();
		const staff = await t.makeStaff('Mira');
		const pending = expectPending(
			await t.asAgent(runId, 'staff.archive', { staffId: staff, version: 1 })
		);
		await t.run((db) =>
			decideProposal(db, t.context(t.user), {
				proposalId: pending.id,
				decision: 'setuju',
				payloadHash: pending.payloadHash
			})
		);
		expect((await t.overview()).stuck).toHaveLength(0);
	});

	it('jalan ulang usulan agen ditolak saat agen dijeda, dan hanya pengguna yang boleh', async () => {
		const t = await tenant('stuck-pause');
		const { runId } = await t.startRun();
		const { proposalId } = await approveWithoutExecuting(t, runId);

		const byAgent = await t.run((db) =>
			retryProposal(db, t.context({ type: 'agent', id: runId }), proposalId)
		);
		expect(byAgent).toMatchObject({ kind: 'rejected', code: 'forbidden' });

		await t.run((db) => setAgentPaused(db, t.context(t.user), true));
		const paused = await t.run((db) => retryProposal(db, t.context(t.user), proposalId));
		expect(paused).toMatchObject({ kind: 'rejected', code: 'agent_paused' });
	});
});
