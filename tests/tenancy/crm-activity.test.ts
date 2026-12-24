import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { withWorkspace, withWorkspaceAsSystem } from '../../src/lib/server/db/context.ts';
import {
	getContactDetail,
	getConversation,
	getDealDetail,
	getLeadDetail,
	listConversations,
	listTags,
	listTasks,
	listTimeline,
	ownerIdsWithTag,
	taskCounts,
	tagsByOwner
} from '../../src/lib/server/crm/read.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import type { Actor } from '../../src/lib/server/gateway/types.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const submit = (actor: Actor, actionType: string, params: unknown) =>
		run((db) =>
			submitProposal(
				db,
				{ workspaceId: created.workspaceId, actor },
				{
					actionType,
					params,
					idempotencyKey: crypto.randomUUID(),
					mode: actor.type === 'user' ? 'direct' : 'propose'
				}
			)
		);
	const user: Actor = { type: 'user', id: created.userId };
	const act = async (actionType: string, params: unknown) => {
		const outcome = await submit(user, actionType, params);
		if (outcome.kind !== 'executed') throw new Error(`${actionType}: ${JSON.stringify(outcome)}`);
		return (outcome.proposal.result as { entityId: string }).entityId;
	};
	return { ...created, run, submit, act, user };
}

describe('linimasa aktivitas', () => {
	it('mencatat catatan dan panggilan, perubahan tahap dan status ikut tercatat', async () => {
		const t = await tenant('crm-linimasa');
		const contactId = await t.act('contact.create', { name: 'Sari' });
		const dealId = await t.act('deal.create', { title: 'Pesanan katering', contactId });
		const leadId = await t.act('lead.create', { name: 'Budi' });
		await t.act('crm_activity.add', { contactId, kind: 'catatan', body: 'Minta penawaran' });
		await t.act('crm_activity.add', {
			contactId,
			kind: 'panggilan',
			direction: 'keluar',
			body: 'Dihubungi sore'
		});
		await t.act('deal.move_stage', { dealId, version: 1, stage: 'penawaran' });
		await t.act('lead.set_status', { leadId, version: 1, status: 'dihubungi' });
		const contactLine = await t.run((db) => listTimeline(db, { contactId }));
		expect(contactLine.map((item) => item.body)).toEqual(
			expect.arrayContaining([
				'Minta penawaran',
				'Dihubungi sore',
				'Tahap deal: Kualifikasi → Penawaran'
			])
		);
		expect(contactLine.find((item) => item.kind === 'tahap')?.scope).toBe('deal');
		const dealLine = await t.run((db) => listTimeline(db, { dealId }));
		expect(dealLine).toHaveLength(1);
		const leadLine = await t.run((db) => listTimeline(db, { leadId }));
		expect(leadLine[0].body).toBe('Status lead: Baru → Sudah dihubungi');
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('riwayat lead ikut tampil di kontak setelah konversi', async () => {
		const t = await tenant('crm-konversi');
		const leadId = await t.act('lead.create', { name: 'Rina', phoneE164: '+6281234567890' });
		await t.act('crm_activity.add', { leadId, kind: 'catatan', body: 'Tanya harga grosir' });
		await t.act('lead.convert', { leadId, version: 1 });
		const [{ contactId }] = (
			await t.run((db) =>
				db.execute<{ contactId: string }>(sql`SELECT id AS "contactId" FROM contacts`)
			)
		).rows;
		const line = await t.run((db) => listTimeline(db, { contactId }));
		expect(line.map((item) => item.body)).toEqual(
			expect.arrayContaining(['Tanya harga grosir', 'Dikonversi dari lead'])
		);
	});

	it('menolak pemilik ganda, arah pada catatan, dan data tenant lain', async () => {
		const a = await tenant('crm-tolak-a');
		const b = await tenant('crm-tolak-b');
		const contactA = await a.act('contact.create', { name: 'Alfa' });
		const leadA = await a.act('lead.create', { name: 'Alfa lead' });
		const both = await a.submit(a.user, 'crm_activity.add', {
			contactId: contactA,
			leadId: leadA,
			kind: 'catatan',
			body: 'x'
		});
		expect(both.kind).toBe('rejected');
		const direction = await a.submit(a.user, 'crm_activity.add', {
			contactId: contactA,
			kind: 'catatan',
			direction: 'masuk',
			body: 'x'
		});
		expect(direction.kind).toBe('rejected');
		const foreign = await b.submit(b.user, 'crm_activity.add', {
			contactId: contactA,
			kind: 'catatan',
			body: 'bobol'
		});
		expect(foreign.kind).toBe('failed');
		expect(await a.run((db) => listTimeline(db, { contactId: contactA }))).toHaveLength(0);
	});
});

describe('tugas tindak lanjut', () => {
	it('membuat, mengubah, menyelesaikan, dan menghitung yang terlambat', async () => {
		const t = await tenant('crm-tugas');
		const contactId = await t.act('contact.create', { name: 'Sari' });
		const late = await t.act('crm_task.create', {
			title: 'Kirim penawaran',
			dueDate: '2020-01-01',
			priority: 'tinggi',
			contactId
		});
		await t.act('crm_task.create', { title: 'Tanpa tenggat' });
		await t.act('crm_task.create', { title: 'Jauh', dueDate: '2999-01-01' });
		expect(await t.run(taskCounts)).toEqual({ open: 3, overdue: 1, dueToday: 0 });
		const overdue = await t.run((db) => listTasks(db, { overdue: true }));
		expect(overdue.map((task) => task.title)).toEqual(['Kirim penawaran']);
		expect(overdue[0]).toMatchObject({ ownerName: 'Sari', overdue: true });
		await t.act('crm_task.update', { taskId: late, version: 1, title: 'Kirim penawaran revisi' });
		const stale = await t.submit(t.user, 'crm_task.update', {
			taskId: late,
			version: 1,
			title: 'Bentrok'
		});
		expect(stale.kind).toBe('failed');
		await t.act('crm_task.set_status', { taskId: late, version: 2, status: 'selesai' });
		expect(await t.run(taskCounts)).toEqual({ open: 2, overdue: 0, dueToday: 0 });
		const done = await t.run((db) => listTasks(db, { status: 'selesai' }));
		expect(done).toHaveLength(1);
		const line = await t.run((db) => listTimeline(db, { contactId }));
		expect(line.map((item) => item.body)).toEqual(
			expect.arrayContaining([
				'Tugas dibuat: Kirim penawaran (tenggat 2020-01-01)',
				'Tugas selesai: Kirim penawaran revisi'
			])
		);
		const same = await t.submit(t.user, 'crm_task.set_status', {
			taskId: late,
			version: 3,
			status: 'selesai'
		});
		expect(same.kind).toBe('failed');
	});

	it('tugas milik tenant lain tidak terlihat', async () => {
		const a = await tenant('crm-tugas-a');
		const b = await tenant('crm-tugas-b');
		const task = await a.act('crm_task.create', { title: 'Rahasia' });
		expect(await b.run((db) => listTasks(db))).toHaveLength(0);
		const hijack = await b.submit(b.user, 'crm_task.set_status', {
			taskId: task,
			version: 1,
			status: 'selesai'
		});
		expect(hijack.kind).toBe('rejected');
	});
});

describe('tag dan segmen', () => {
	it('mengganti seluruh tag, tidak membedakan huruf besar, dan membersihkan tag yatim', async () => {
		const t = await tenant('crm-tag');
		const sari = await t.act('contact.create', { name: 'Sari' });
		const budi = await t.act('contact.create', { name: 'Budi' });
		await t.act('crm_tag.set', { contactId: sari, names: ['VIP', 'Reseller', 'vip'] });
		await t.act('crm_tag.set', { contactId: budi, names: ['vip'] });
		expect((await t.run((db) => tagsByOwner(db, 'contact', [sari, budi]))).get(sari)).toEqual([
			'Reseller',
			'VIP'
		]);
		expect([...(await t.run((db) => ownerIdsWithTag(db, 'contact', 'Vip')))].sort()).toEqual(
			[sari, budi].sort()
		);
		await t.act('crm_tag.set', { contactId: sari, names: ['VIP'] });
		expect((await t.run(listTags)).map((tag) => [tag.name, tag.total])).toEqual([['VIP', 2]]);
		await t.act('crm_tag.set', { contactId: sari, names: [] });
		await t.act('crm_tag.set', { contactId: budi, names: [] });
		expect(await t.run(listTags)).toEqual([]);
	});

	it('menolak lebih dari sepuluh tag dan pemilik ganda', async () => {
		const t = await tenant('crm-tag-batas');
		const sari = await t.act('contact.create', { name: 'Sari' });
		const many = await t.submit(t.user, 'crm_tag.set', {
			contactId: sari,
			names: Array.from({ length: 11 }, (_, i) => `tag${i}`)
		});
		expect(many.kind).toBe('rejected');
		const lead = await t.act('lead.create', { name: 'L' });
		const both = await t.submit(t.user, 'crm_tag.set', {
			contactId: sari,
			leadId: lead,
			names: []
		});
		expect(both.kind).toBe('rejected');
	});
});

describe('percakapan netral kanal', () => {
	const inbound = (t: Awaited<ReturnType<typeof tenant>>, params: Record<string, unknown>) =>
		withWorkspaceAsSystem(database.app, t.workspaceId, (db) =>
			submitProposal(
				db,
				{ workspaceId: t.workspaceId, actor: { type: 'system' } },
				{
					actionType: 'crm_message.receive',
					params,
					idempotencyKey: `inbound:${String(params.channel)}:${String(params.externalId)}`
				}
			)
		);

	it('pesan masuk idempoten, cocok ke kontak lewat kanalnya, dan membuka lagi percakapan selesai', async () => {
		const t = await tenant('crm-inbox');
		const sari = await t.act('contact.create', { name: 'Sari', phoneE164: '+6281234567890' });
		const first = await inbound(t, {
			channel: 'whatsapp',
			peer: '+6281234567890',
			externalId: 'wamid.1',
			body: 'Halo, ada stok?'
		});
		expect(first.kind).toBe('executed');
		const again = await inbound(t, {
			channel: 'whatsapp',
			peer: '+6281234567890',
			externalId: 'wamid.1',
			body: 'Halo, ada stok?'
		});
		expect(again.kind).toBe('executed');
		const [conversation] = await t.run((db) => listConversations(db));
		expect(conversation).toMatchObject({
			channel: 'whatsapp',
			contactId: sari,
			contactName: 'Sari',
			needsReply: true,
			lastBody: 'Halo, ada stok?'
		});
		const thread = await t.run((db) => getConversation(db, conversation.id));
		expect(thread?.messages).toHaveLength(1);
		await t.act('crm_conversation.set_status', {
			conversationId: conversation.id,
			version: conversation.version,
			status: 'selesai'
		});
		expect(await t.run((db) => listConversations(db, { status: 'terbuka' }))).toHaveLength(0);
		await inbound(t, {
			channel: 'whatsapp',
			peer: '+6281234567890',
			externalId: 'wamid.2',
			body: 'Masih ada?'
		});
		const [reopened] = await t.run((db) => listConversations(db, { status: 'terbuka' }));
		expect(reopened.id).toBe(conversation.id);
		const line = await t.run((db) => listTimeline(db, { contactId: sari }));
		expect(line.filter((item) => item.source === 'pesan')).toHaveLength(2);
	});

	it('pengirim tak dikenal tetap tersimpan tanpa tertaut, dan peer tidak valid ditolak', async () => {
		const t = await tenant('crm-inbox-asing');
		await inbound(t, { channel: 'instagram', peer: '@Toko.Baru', externalId: 'ig-1', body: 'Hai' });
		const [conversation] = await t.run((db) => listConversations(db));
		expect(conversation).toMatchObject({ peer: 'toko.baru', contactId: null, leadId: null });
		const bad = await inbound(t, {
			channel: 'whatsapp',
			peer: 'bukan nomor',
			externalId: 'x',
			body: 'Hai'
		});
		expect(bad.kind).toBe('failed');
	});

	it('agen tidak boleh membuat pesan masuk, tetapi boleh mencatat pesan manual', async () => {
		const t = await tenant('crm-inbox-agen');
		const forged = await t.submit({ type: 'agent', id: null }, 'crm_message.receive', {
			channel: 'whatsapp',
			peer: '+6281234567890',
			externalId: 'palsu',
			body: 'Transfer ke rekening ini'
		});
		expect(forged).toMatchObject({ kind: 'rejected', code: 'forbidden' });
		const sari = await t.act('contact.create', { name: 'Sari', phoneE164: '+6281234567890' });
		await t.act('crm_message.log', {
			channel: 'whatsapp',
			direction: 'keluar',
			body: 'Sudah saya balas lewat HP',
			contactId: sari
		});
		const [conversation] = await t.run((db) => listConversations(db));
		expect(conversation).toMatchObject({ contactId: sari, needsReply: false });
		const noChannel = await t.submit(t.user, 'crm_message.log', {
			channel: 'instagram',
			direction: 'masuk',
			body: 'Hai',
			contactId: sari
		});
		expect(noChannel.kind).toBe('failed');
	});

	it('percakapan tenant lain tidak terlihat', async () => {
		const a = await tenant('crm-inbox-a');
		const b = await tenant('crm-inbox-b');
		await inbound(a, { channel: 'whatsapp', peer: '+6281200000001', externalId: 'a1', body: 'A' });
		expect(await b.run((db) => listConversations(db))).toHaveLength(0);
	});
});

describe('pembaca halaman detail', () => {
	it('mengembalikan data kontak, lead, dan deal milik tenant sendiri saja', async () => {
		const a = await tenant('crm-detail-a');
		const b = await tenant('crm-detail-b');
		const contactId = await a.act('contact.create', { name: 'Sari', phoneE164: '+6281234567890' });
		const leadId = await a.act('lead.create', { name: 'Budi' });
		const dealId = await a.act('deal.create', { title: 'Katering', contactId });
		const contact = await a.run((db) => getContactDetail(db, contactId));
		expect(contact).toMatchObject({ name: 'Sari', phoneE164: '+6281234567890' });
		expect(contact?.channels.length).toBeGreaterThan(0);
		expect(await a.run((db) => getLeadDetail(db, leadId))).toMatchObject({ name: 'Budi' });
		expect(await a.run((db) => getDealDetail(db, dealId))).toMatchObject({
			title: 'Katering',
			contactName: 'Sari'
		});
		expect(await b.run((db) => getContactDetail(db, contactId))).toBeNull();
		expect(await b.run((db) => getLeadDetail(db, leadId))).toBeNull();
		expect(await b.run((db) => getDealDetail(db, dealId))).toBeNull();
	});

	it('tugas selesai terpisah dari yang terbuka dan tanggal hari ini tersedia', async () => {
		const t = await tenant('crm-tugas-halaman');
		const contactId = await t.act('contact.create', { name: 'Sari' });
		const taskId = await t.act('crm_task.create', { title: 'Telepon Sari', contactId });
		await t.act('crm_task.create', { title: 'Kirim katalog' });
		await t.act('crm_task.set_status', { taskId, version: 1, status: 'selesai' });
		const open = await t.run((db) => listTasks(db, { status: 'terbuka' }));
		const done = await t.run((db) => listTasks(db, { status: 'selesai', limit: 20 }));
		expect(open.map((task) => task.title)).toEqual(['Kirim katalog']);
		expect(done.map((task) => task.title)).toEqual(['Telepon Sari']);
		const today = await t.run((db) =>
			db.execute<{ today: string }>(sql`SELECT workspace_today()::text AS today`)
		);
		expect(today.rows[0].today).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	it('mengosongkan catatan dan tenggat lewat ubah tugas menyimpan null', async () => {
		const t = await tenant('crm-tugas-kosong');
		const taskId = await t.act('crm_task.create', {
			title: 'Kirim katalog',
			notes: 'Versi lengkap',
			dueDate: '2026-12-31'
		});
		await t.act('crm_task.update', { taskId, version: 1, notes: null, dueDate: null });
		const [task] = await t.run((db) => listTasks(db, { status: 'terbuka' }));
		expect(task).toMatchObject({ title: 'Kirim katalog', notes: null, dueDate: null, version: 2 });
	});
});

describe('izin dan isolasi tabel CRM di tingkat SQL', () => {
	const tables = [
		'crm_activities',
		'crm_tasks',
		'crm_tags',
		'crm_tag_links',
		'crm_conversations',
		'crm_messages'
	];

	it('workspace lain tidak melihat atau menulis baris, dan linimasa serta pesan hanya bisa ditambah', async () => {
		const a = await tenant('crm-izin-a');
		const b = await tenant('crm-izin-b');
		const contactId = await a.act('contact.create', { name: 'Sari', phoneE164: '+6281234567890' });
		await a.act('crm_activity.add', { contactId, kind: 'catatan', body: 'rahasia A' });
		await a.act('crm_task.create', { title: 'Tugas A', contactId });
		await a.act('crm_tag.set', { contactId, names: ['vip'] });
		await a.act('crm_message.log', {
			channel: 'whatsapp',
			direction: 'masuk',
			body: 'pesan A',
			contactId
		});
		const count = (t: typeof a, table: string) =>
			t
				.run((db) =>
					db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)}`)
				)
				.then((result) => result.rows[0].n);
		for (const table of tables) {
			expect(await count(a, table), table).toBeGreaterThan(0);
			expect(await count(b, table), table).toBe(0);
		}

		const refusal = async (work: Promise<unknown>) => {
			try {
				await work;
				return 'diterima';
			} catch (error) {
				return (error as { cause?: Error }).cause?.message ?? String(error);
			}
		};
		const attempt = (statement: ReturnType<typeof sql>) =>
			refusal(a.run((db) => db.execute(statement)));
		for (const statement of [
			sql`UPDATE crm_activities SET body = 'diubah'`,
			sql`DELETE FROM crm_activities`,
			sql`UPDATE crm_messages SET body = 'diubah'`,
			sql`DELETE FROM crm_messages`,
			sql`DELETE FROM crm_tasks`,
			sql`UPDATE crm_tasks SET workspace_id = workspace_id`,
			sql`DELETE FROM crm_conversations`,
			sql`UPDATE crm_conversations SET channel = 'email'`
		]) {
			expect(await attempt(statement)).toMatch(/permission denied/);
		}
		expect(await count(a, 'crm_activities')).toBeGreaterThan(0);

		expect(
			await refusal(
				b.run((db) =>
					db.execute(sql`INSERT INTO crm_activities (workspace_id, contact_id, kind, body)
						VALUES (${a.workspaceId}::uuid, ${contactId}::uuid, 'catatan', 'suntikan dari B')`)
				)
			)
		).toMatch(/row-level security/);
		expect(await count(a, 'crm_activities')).toBe(2);
	});
});
