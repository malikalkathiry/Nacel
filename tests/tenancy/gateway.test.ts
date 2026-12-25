import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { pendingApprovalCount } from '../../src/lib/server/gateway/read.ts';
import {
	findAction,
	forbiddenActions,
	registeredActionTypes
} from '../../src/lib/server/gateway/registry.ts';
import {
	cancelProposal,
	decideAndExecute,
	decideProposal,
	executeProposal,
	setAgentPaused,
	submitProposal,
	type GatewayContext,
	type SubmitInput
} from '../../src/lib/server/gateway/service.ts';
import type { Actor, GatewayOutcome } from '../../src/lib/server/gateway/types.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import {
	auditEvents,
	contacts,
	products,
	suppliers,
	proposals,
	stockMovements
} from '../../src/lib/server/db/schema.ts';
import { useDatabase } from '../support/database.ts';
import { failureCode } from '../support/errors.ts';

const database = useDatabase();

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const user: Actor = { type: 'user', id: created.userId };
	const agent: Actor = { type: 'agent', id: null };
	const context = (actor: Actor): GatewayContext => ({ workspaceId: created.workspaceId, actor });
	const run = <T>(work: (db: Parameters<Parameters<typeof withWorkspace>[2]>[0]) => Promise<T>) =>
		withWorkspace(database.app, created, work);
	return {
		...created,
		user,
		agent,
		run,
		context,
		submit: (
			actor: Actor,
			input: Omit<SubmitInput, 'idempotencyKey'> & { idempotencyKey?: string }
		) =>
			run((db) =>
				submitProposal(db, context(actor), {
					idempotencyKey: crypto.randomUUID(),
					...input
				})
			),
		approve: (proposalId: string, payloadHash: string) =>
			decideAndExecute(run, context({ type: 'user', id: created.userId }), {
				proposalId,
				decision: 'setuju',
				payloadHash
			}),
		audit: () => run((db) => db.select().from(auditEvents).orderBy(auditEvents.seq)),
		chain: () => run((db) => verifyAuditChain(db))
	};
}

type T = Awaited<ReturnType<typeof tenant>>;

function expectKind(outcome: GatewayOutcome, kind: GatewayOutcome['kind']) {
	expect(outcome.kind).toBe(kind);
	return outcome as Extract<GatewayOutcome, { proposal: unknown }>;
}

async function createProduct(t: T, name = 'Rayon hitam') {
	const outcome = expectKind(
		await t.submit(t.agent, { actionType: 'product.create', params: { name } }),
		'executed'
	);
	return (outcome.proposal.result as { entityId: string }).entityId;
}

async function stockProposal(t: T, productId: string, qtyDelta: string, reason = 'penyesuaian') {
	return expectKind(
		await t.submit(t.agent, {
			actionType: 'stock.adjust',
			params: { productId, qtyDelta, reason }
		}),
		'pending'
	).proposal;
}

const movementCount = (t: T, productId: string) =>
	t.run((db) => db.select().from(stockMovements).where(eq(stockMovements.productId, productId)));

describe('aksi R1', () => {
	it('dieksekusi sinkron oleh kebijakan dengan asal-usul dan jejak audit lengkap', async () => {
		const t = await tenant('r1');
		const outcome = expectKind(
			await t.submit(t.agent, { actionType: 'contact.create', params: { name: 'Bu Rina' } }),
			'executed'
		);
		const rows = await t.run((db) => db.select().from(contacts));
		expect(rows).toHaveLength(1);
		expect(rows[0].createdByType).toBe('agent');
		expect(rows[0].createdByProposalId).toBe(outcome.proposal.id);
		const types = (await t.audit()).map((event) => event.eventType);
		expect(types).toEqual(['usulan_dibuat', 'disetujui_kebijakan', 'dieksekusi']);
		expect(await t.chain()).toMatchObject({ valid: true, checked: 3 });
	});

	it('parameter yang tidak sah ditolak tanpa menyimpan apa pun', async () => {
		const t = await tenant('invalid');
		for (const params of [
			{ name: 'x', ekstra: 1 },
			{ name: '' },
			{},
			{ name: 'x', email: 'bukan-email' }
		]) {
			const outcome = await t.submit(t.agent, { actionType: 'contact.create', params });
			expect(outcome).toMatchObject({ kind: 'rejected', code: 'invalid_params' });
		}
		expect(await t.run((db) => db.select().from(proposals))).toHaveLength(0);
	});

	it('menyebut kolom yang tidak dikenal agar pengaju bisa memperbaikinya', async () => {
		const t = await tenant('kolom-asing');
		const outcome = await t.submit(t.agent, {
			actionType: 'contact.create',
			params: { name: 'x', version: 1 }
		});
		expect(outcome).toMatchObject({
			kind: 'rejected',
			code: 'invalid_params',
			fields: ['version']
		});
	});
});

describe('aksi R3 dan tak dikenal', () => {
	it('ditolak, dicatat sebagai percobaan, dan tidak membuat usulan', async () => {
		const t = await tenant('r3');
		const transfer = await t.submit(t.agent, {
			actionType: 'payment.transfer',
			params: { to: 'x' }
		});
		const unknown = await t.submit(t.agent, { actionType: 'aksi.ngarang', params: {} });
		expect(transfer).toMatchObject({ kind: 'rejected', code: 'forbidden_action' });
		expect(unknown).toMatchObject({ kind: 'rejected', code: 'unknown_action' });
		const events = await t.audit();
		expect(events.map((event) => event.eventType)).toEqual([
			'percobaan_ditolak',
			'percobaan_ditolak'
		]);
		expect(await t.run((db) => db.select().from(proposals))).toHaveLength(0);
	});

	it('menyarankan nama aksi terdaftar yang paling mirip, sesuai hak pengirim', async () => {
		const t = await tenant('saran');
		const guess = await t.submit(t.agent, { actionType: 'purchase_order.create', params: {} });
		const typo = await t.submit(t.agent, { actionType: 'cash.category.create', params: {} });
		const unknown = await t.submit(t.agent, { actionType: 'aksi.ngarang', params: {} });
		const agentImport = await t.submit(t.agent, { actionType: 'cash.import.create', params: {} });
		const userImport = await t.submit(t.user, { actionType: 'cash.import.create', params: {} });
		expect(guess).toMatchObject({ kind: 'rejected', code: 'unknown_action' });
		expect(guess.kind === 'rejected' && guess.message).toContain(
			'Mungkin maksudmu: po.create_draft'
		);
		expect(typo.kind === 'rejected' && typo.message).toBe(
			'Aksi tidak dikenal. Mungkin maksudmu: cash_category.create.'
		);
		expect(unknown.kind === 'rejected' && unknown.message).toBe('Aksi tidak dikenal.');
		expect(findAction('cash_import.create')?.userOnly).toBe(true);
		expect(agentImport.kind === 'rejected' && agentImport.message).not.toContain(
			'cash_import.create'
		);
		expect(userImport.kind === 'rejected' && userImport.message).toContain('cash_import.create');
		expect(await t.run((db) => db.select().from(proposals))).toHaveLength(0);
	});
});

describe('aksi R2 dan persetujuan', () => {
	it('menunggu persetujuan, terikat hash, lalu dieksekusi sekali', async () => {
		const t = await tenant('r2');
		const productId = await createProduct(t);
		const proposal = await stockProposal(t, productId, '25');
		expect(await movementCount(t, productId)).toHaveLength(0);
		expect(proposal.impacts[0]).toMatch(/: \+25 .*\(Stok 0 → 25\)$/);

		const decide = (hash: string, actor: Actor = t.user) =>
			t.run((db) =>
				decideProposal(db, t.context(actor), {
					proposalId: proposal.id,
					decision: 'setuju',
					payloadHash: hash
				})
			);
		expect(await decide('0'.repeat(64))).toMatchObject({ kind: 'rejected', code: 'hash_mismatch' });
		expect(await decide(proposal.payloadHash, t.agent)).toMatchObject({
			kind: 'rejected',
			code: 'forbidden'
		});
		expect(await movementCount(t, productId)).toHaveLength(0);

		const executed = expectKind(await t.approve(proposal.id, proposal.payloadHash), 'executed');
		expect(executed.proposal.status).toBe('berhasil');
		expect(await movementCount(t, productId)).toHaveLength(1);

		const again = await t.run((db) => executeProposal(db, t.context(t.user), proposal.id));
		expect(again.kind).toBe('executed');
		expect(await movementCount(t, productId)).toHaveLength(1);
		expect(await t.approve(proposal.id, proposal.payloadHash)).toMatchObject({
			kind: 'rejected',
			code: 'bad_state'
		});

		const product = await t.run((db) =>
			db.select().from(products).where(eq(products.id, productId))
		);
		expect(product[0].version).toBe(2);
		expect(await t.chain()).toMatchObject({ valid: true });
	});

	it('ditolak oleh operator tidak mengubah apa pun', async () => {
		const t = await tenant('tolak');
		const productId = await createProduct(t);
		const proposal = await stockProposal(t, productId, '5');
		const declined = await t.run((db) =>
			decideProposal(db, t.context(t.user), {
				proposalId: proposal.id,
				decision: 'tolak',
				payloadHash: proposal.payloadHash,
				reason: 'tidak perlu'
			})
		);
		expect(declined.kind).toBe('declined');
		expect(await movementCount(t, productId)).toHaveLength(0);
		expect(await t.approve(proposal.id, proposal.payloadHash)).toMatchObject({ code: 'bad_state' });
	});

	it('usulan kedaluwarsa tidak bisa disetujui dan statusnya tersimpan', async () => {
		const t = await tenant('kedaluwarsa');
		const productId = await createProduct(t);
		const proposal = await stockProposal(t, productId, '5');
		await database.admin.query(
			"UPDATE proposals SET expires_at = now() - interval '1 second' WHERE id = $1",
			[proposal.id]
		);
		expect(await t.approve(proposal.id, proposal.payloadHash)).toMatchObject({
			kind: 'rejected',
			code: 'expired'
		});
		const stored = await t.run((db) =>
			db.select().from(proposals).where(eq(proposals.id, proposal.id))
		);
		expect(stored[0].status).toBe('kedaluwarsa');
		expect((await t.audit()).some((event) => event.eventType === 'kedaluwarsa')).toBe(true);
		expect(await movementCount(t, productId)).toHaveLength(0);
	});

	it('kegagalan handler dicatat, perubahan bisnis dibatalkan, dan status tersimpan', async () => {
		const t = await tenant('gagal');
		const productId = await createProduct(t);
		const proposal = await stockProposal(t, productId, '-10');
		const outcome = expectKind(await t.approve(proposal.id, proposal.payloadHash), 'failed');
		expect(outcome.proposal.status).toBe('gagal');
		expect(outcome.proposal.error).toContain('negatif');
		expect(await movementCount(t, productId)).toHaveLength(0);
		const types = (await t.audit()).map((event) => event.eventType);
		expect(types).toContain('gagal');
		expect(await t.chain()).toMatchObject({ valid: true });
	});

	it('galat basis data di handler tidak merusak transaksi dan tidak membocorkan detail', async () => {
		const t = await tenant('galat-db');
		expectKind(
			await t.submit(t.agent, {
				actionType: 'supplier.create',
				params: { name: 'Pemasok Satu' }
			}),
			'executed'
		);
		const outcome = expectKind(
			await t.submit(t.agent, {
				actionType: 'supplier.create',
				params: { name: 'Pemasok Satu' }
			}),
			'failed'
		);
		expect(outcome.proposal.status).toBe('gagal');
		expect(outcome.proposal.error).toBe('Nama pemasok ini sudah ada. Pakai nama yang berbeda.');
		expect(outcome.proposal.error).not.toMatch(/suppliers_name_key|duplicate key/);
		expect(await t.run((db) => db.select().from(suppliers))).toHaveLength(1);
		expect((await t.audit()).filter((event) => event.eventType === 'gagal')).toHaveLength(1);
		expect(await t.chain()).toMatchObject({ valid: true });
	});

	it('usulan yang datanya berubah menjadi digantikan dan tidak dipaksakan', async () => {
		const t = await tenant('basi');
		const productId = await createProduct(t);
		const first = await stockProposal(t, productId, '10');
		const second = await stockProposal(t, productId, '3');
		expectKind(await t.approve(first.id, first.payloadHash), 'executed');
		expect(await t.approve(second.id, second.payloadHash)).toMatchObject({
			kind: 'rejected',
			code: 'stale'
		});
		const stored = await t.run((db) =>
			db.select().from(proposals).where(eq(proposals.id, second.id))
		);
		expect(stored[0].status).toBe('digantikan');
		expect(await movementCount(t, productId)).toHaveLength(1);
	});

	it('dua persetujuan bersamaan hanya mengeksekusi sekali', async () => {
		const t = await tenant('balap');
		const productId = await createProduct(t);
		const proposal = await stockProposal(t, productId, '7');
		const results = await Promise.all([
			t.approve(proposal.id, proposal.payloadHash),
			t.approve(proposal.id, proposal.payloadHash),
			t.approve(proposal.id, proposal.payloadHash)
		]);
		expect(results.filter((result) => result.kind === 'executed')).toHaveLength(1);
		expect(await movementCount(t, productId)).toHaveLength(1);
		expect(await t.chain()).toMatchObject({ valid: true });
	});

	it('pembatalan oleh operator menutup usulan yang menunggu', async () => {
		const t = await tenant('batal');
		const productId = await createProduct(t);
		const proposal = await stockProposal(t, productId, '4');
		await t.run((db) => cancelProposal(db, t.context(t.user), proposal.id));
		expect(await t.approve(proposal.id, proposal.payloadHash)).toMatchObject({ code: 'bad_state' });
	});

	it('hitungan usulan menunggu hanya milik workspace sendiri dan turun saat dibatalkan', async () => {
		const a = await tenant('hitung-a');
		const b = await tenant('hitung-b');
		const productId = await createProduct(a);
		expect(await a.run(pendingApprovalCount)).toBe(0);
		const proposal = await stockProposal(a, productId, '5');
		expect(await a.run(pendingApprovalCount)).toBe(1);
		expect(await b.run(pendingApprovalCount)).toBe(0);
		await a.run((db) => cancelProposal(db, a.context(a.user), proposal.id));
		expect(await a.run(pendingApprovalCount)).toBe(0);
	});
});

describe('aksi langsung pengguna', () => {
	it('R2 oleh pengguna sendiri berjalan tanpa langkah persetujuan dan tetap diaudit', async () => {
		const t = await tenant('langsung');
		const productId = await createProduct(t);
		const outcome = expectKind(
			await t.submit(t.user, {
				mode: 'direct',
				actionType: 'stock.adjust',
				params: { productId, qtyDelta: '12', reason: 'penyesuaian' }
			}),
			'executed'
		);
		expect(outcome.proposal.status).toBe('berhasil');
		const events = (await t.audit()).filter((event) => event.proposalId === outcome.proposal.id);
		expect(events.map((event) => event.eventType)).toEqual([
			'usulan_dibuat',
			'disetujui',
			'dieksekusi'
		]);
		expect(events[1].actorType).toBe('user');
	});

	it('agen tidak bisa memakai jalur langsung', async () => {
		const t = await tenant('langsung-agen');
		const outcome = await t.submit(t.agent, {
			mode: 'direct',
			actionType: 'contact.create',
			params: { name: 'X' }
		});
		expect(outcome).toMatchObject({ kind: 'rejected', code: 'forbidden' });
	});
});

describe('idempotensi', () => {
	it('kunci sama dengan isi sama mengembalikan usulan yang sama, isi beda ditolak', async () => {
		const t = await tenant('idem');
		const productId = await createProduct(t);
		const input = {
			idempotencyKey: 'kunci-idempotensi-1',
			actionType: 'stock.adjust',
			params: { productId, qtyDelta: '5', reason: 'penyesuaian' }
		};
		const first = expectKind(await t.submit(t.agent, input), 'pending');
		const second = expectKind(await t.submit(t.agent, input), 'pending');
		expect(second.proposal.id).toBe(first.proposal.id);
		const conflicting = await t.submit(t.agent, {
			...input,
			params: { productId, qtyDelta: '6', reason: 'penyesuaian' }
		});
		expect(conflicting).toMatchObject({ kind: 'rejected', code: 'idempotency_conflict' });
	});

	it('permintaan paralel dengan kunci sama menghasilkan satu usulan', async () => {
		const t = await tenant('idem-paralel');
		const results = await Promise.all(
			Array.from({ length: 10 }, () =>
				t.submit(t.agent, {
					idempotencyKey: 'kunci-paralel-1',
					actionType: 'contact.create',
					params: { name: 'Paralel' }
				})
			)
		);
		expect(
			new Set(results.map((result) => (result as { proposal: { id: string } }).proposal.id)).size
		).toBe(1);
		expect(await t.run((db) => db.select().from(contacts))).toHaveLength(1);
	});
});

describe('jeda agen', () => {
	it('membatalkan usulan agen yang menunggu dan menolak usulan baru, pengguna tetap bisa bekerja', async () => {
		const t = await tenant('jeda');
		const productId = await createProduct(t);
		const waiting = await stockProposal(t, productId, '9');
		const paused = await t.run((db) => setAgentPaused(db, t.context(t.user), true));
		expect(paused).toEqual({ changed: true, cancelled: 1 });

		expect(await t.approve(waiting.id, waiting.payloadHash)).toMatchObject({ code: 'bad_state' });
		expect(
			await t.submit(t.agent, { actionType: 'contact.create', params: { name: 'Baru' } })
		).toMatchObject({ kind: 'rejected', code: 'agent_paused' });
		expectKind(
			await t.submit(t.user, {
				mode: 'direct',
				actionType: 'contact.create',
				params: { name: 'Langsung' }
			}),
			'executed'
		);

		await t.run((db) => setAgentPaused(db, t.context(t.user), false));
		expectKind(
			await t.submit(t.agent, { actionType: 'contact.create', params: { name: 'Sesudah' } }),
			'executed'
		);
		const types = (await t.audit()).map((event) => event.eventType);
		expect(types).toContain('jeda_agen');
		expect(types).toContain('lanjut_agen');
		expect(await t.chain()).toMatchObject({ valid: true });
	});
});

describe('isolasi antar workspace', () => {
	it('usulan dan audit satu workspace tidak terlihat atau bisa diputuskan workspace lain', async () => {
		const a = await tenant('iso-a');
		const b = await tenant('iso-b');
		const productId = await createProduct(a);
		const proposal = await stockProposal(a, productId, '5');
		await createProduct(b, 'Barang B');

		expect(
			await b.run((db) => db.select().from(proposals).where(eq(proposals.id, proposal.id)))
		).toHaveLength(0);
		expect(await b.approve(proposal.id, proposal.payloadHash)).toMatchObject({ code: 'not_found' });
		const seenByB = await b.audit();
		expect(seenByB.every((event) => event.workspaceId === b.workspaceId)).toBe(true);
		expect(await a.chain()).toMatchObject({ valid: true });
		expect(await b.chain()).toMatchObject({ valid: true });
	});

	it('aksi pada produk milik workspace lain ditolak', async () => {
		const a = await tenant('lintas-a');
		const b = await tenant('lintas-b');
		const productOfA = await createProduct(a);
		const outcome = await b.submit(b.agent, {
			actionType: 'stock.adjust',
			params: { productId: productOfA, qtyDelta: '5', reason: 'penyesuaian' }
		});
		expect(outcome).toMatchObject({ kind: 'rejected', code: 'not_found' });
	});
});

describe('audit berantai', () => {
	it('banyak penulisan paralel menghasilkan rantai utuh dengan urutan tanpa celah', async () => {
		const t = await tenant('rantai');
		await Promise.all(
			Array.from({ length: 20 }, (_, index) =>
				t.submit(t.agent, { actionType: 'contact.create', params: { name: `K${index}` } })
			)
		);
		const events = await t.audit();
		expect(events.map((event) => event.seq)).toEqual(events.map((_, index) => index + 1));
		expect(await t.chain()).toMatchObject({ valid: true, checked: 60 });
	});

	it('perubahan isi, penghapusan di tengah, dan pemangkasan ekor terdeteksi', async () => {
		const t = await tenant('rusak');
		for (let i = 0; i < 3; i++) {
			await t.submit(t.agent, { actionType: 'contact.create', params: { name: `R${i}` } });
		}
		expect(await t.chain()).toMatchObject({ valid: true, checked: 9 });

		await database.admin.query(
			'UPDATE audit_events SET after = \'{"diubah":true}\' WHERE workspace_id = $1 AND seq = 4',
			[t.workspaceId]
		);
		expect(await t.chain()).toMatchObject({ valid: false, brokenSeq: 4 });
	});

	it('pemangkasan ekor terdeteksi lewat head', async () => {
		const t = await tenant('ekor');
		await t.submit(t.agent, { actionType: 'contact.create', params: { name: 'E' } });
		await database.admin.query(
			'DELETE FROM audit_events WHERE workspace_id = $1 AND seq = (SELECT max(seq) FROM audit_events WHERE workspace_id = $1)',
			[t.workspaceId]
		);
		expect((await t.chain()).valid).toBe(false);
	});

	it('nacel_app tidak bisa menulis, mengubah, atau memalsukan audit', async () => {
		const t = await tenant('hak-audit');
		await t.submit(t.agent, { actionType: 'contact.create', params: { name: 'H' } });
		const insert = await failureCode(() =>
			t.run((db) =>
				db.insert(auditEvents).values({
					workspaceId: t.workspaceId,
					seq: 99,
					actorType: 'system',
					eventType: 'dieksekusi',
					hash: 'x'
				})
			)
		);
		expect(insert).toBe('42501');
		const intruder = await database.createUser(`penyusup-${crypto.randomUUID()}@example.invalid`);
		const forged = await failureCode(() =>
			t.run((db) =>
				db.execute(
					sql`SELECT append_audit('user', ${intruder}::uuid, 'dieksekusi', NULL, NULL, NULL, NULL, NULL)`
				)
			)
		);
		expect(forged).toBeDefined();
		const badType = await failureCode(() =>
			t.run((db) =>
				db.execute(
					sql`SELECT append_audit('system', NULL, 'tipe_ngarang', NULL, NULL, NULL, NULL, NULL)`
				)
			)
		);
		expect(badType).toBe('23514');
		const heads = await failureCode(() => database.app.query('SELECT * FROM audit_chain_heads'));
		expect(heads).toBe('42501');
	});
});

describe('integritas tabel proposals', () => {
	it('isi, hash, dan status akhir tidak bisa diubah langsung oleh aplikasi', async () => {
		const t = await tenant('integritas');
		const productId = await createProduct(t);
		const proposal = await stockProposal(t, productId, '5');
		const updateParams = await failureCode(() =>
			t.run((db) =>
				db.execute(sql`UPDATE proposals SET params = '{}'::jsonb WHERE id = ${proposal.id}`)
			)
		);
		expect(updateParams).toBe('42501');
		const updateHash = await failureCode(() =>
			t.run((db) =>
				db.execute(sql`UPDATE proposals SET payload_hash = 'x' WHERE id = ${proposal.id}`)
			)
		);
		expect(updateHash).toBe('42501');
		const skip = await failureCode(() =>
			t.run((db) =>
				db.execute(sql`UPDATE proposals SET status = 'berhasil' WHERE id = ${proposal.id}`)
			)
		);
		expect(skip).toBeDefined();
		await t.approve(proposal.id, proposal.payloadHash);
		const reopen = await failureCode(() =>
			t.run((db) =>
				db.execute(sql`UPDATE proposals SET status = 'menunggu' WHERE id = ${proposal.id}`)
			)
		);
		expect(reopen).toBeDefined();
	});
});

describe('paritas registri aksi', () => {
	it('mempertahankan daftar aksi dan API findAction/forbiddenActions', () => {
		const expected = [
			'organization.create',
			'contact.create',
			'contact.update',
			'contact.archive',
			'contact.restore',
			'organization.update',
			'organization.archive',
			'lead.create',
			'lead.set_status',
			'lead.convert',
			'deal.create',
			'deal.move_stage',
			'whatsapp.send',
			'crm_activity.add',
			'crm_task.create',
			'crm_task.update',
			'crm_task.set_status',
			'crm_tag.set',
			'crm_message.log',
			'crm_message.receive',
			'crm_conversation.set_status',
			'product.create',
			'product.set_price',
			'product.archive',
			'product.restore',
			'catalog.archive_products',
			'poster.create_draft',
			'poster.update_slots',
			'poster.approve',
			'studio.create_design',
			'studio.apply_ops',
			'studio.render',
			'studio.from_legacy',
			'studio.delete_design',
			'studio.photoroom_process',
			'studio.canva_create',
			'studio.canva_sync',
			'studio.canva_import',
			'studio.figma_import',
			'studio.upload_poster',
			'supplier.create',
			'supplier_price.set',
			'po.create_draft',
			'po.place',
			'po.receive',
			'stock_location.create',
			'stock.adjust',
			'stock.count',
			'stock.transfer',
			'catalog.import_products',
			'catalog.import_suppliers',
			'staff.create',
			'staff.update',
			'staff.archive',
			'shift_type.create',
			'shift_type.update',
			'shift_type.archive',
			'shift.assign',
			'shift.remove',
			'roster.release',
			'sales_order.create',
			'sales_order.set_status',
			'sales_order.ship',
			'sales_order.return',
			'sales_order.cancel_remaining',
			'sales_import.create',
			'sales_import.cancel',
			'sales_import.commit',
			'sales_import.reclassify',
			'contact_identity.link',
			'contact_identity.unlink',
			'channel_listing.map',
			'channel_listing.unmap',
			'cash_account.create',
			'cash_account.archive',
			'cash_category.create',
			'cash_category.archive',
			'cash_transaction.create_draft',
			'cash_transaction.record_in',
			'cash_transaction.record_out',
			'cash_transaction.categorize',
			'cash_transaction.match',
			'cash_transaction.void',
			'cash_import.create',
			'cash_import.cancel',
			'cash_import.commit',
			'cash_reconciliation.start',
			'cash_reconciliation.toggle',
			'cash_reconciliation.cancel',
			'cash_reconciliation.complete',
			'gmail.send',
			'social_channel.create',
			'social_channel.connect_oauth',
			'social_channel.select_page',
			'social_channel.set_status',
			'social_channel.update_monitoring',
			'social_channel.remove',
			'social_post.create_draft',
			'social_post.update_draft',
			'social_post.schedule',
			'social_post.cancel',
			'social_post.publish',
			'social_post.unpublish',
			'marketplace_shop.map',
			'marketplace_item.map',
			'marketplace_shop.set_sync',
			'marketplace_sync.trigger',
			'marketplace_order.sync'
		];
		expect(registeredActionTypes()).toEqual(expected);
		for (const actionType of expected) {
			expect(findAction(actionType)?.type).toBe(actionType);
		}
		expect(findAction('unknown.action')).toBeUndefined();
		expect([...forbiddenActions]).toEqual([
			'payment.transfer',
			'payment.refund',
			'payout.release',
			'erp.restructure',
			'data.purge'
		]);
	});
});
