import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
	countArchivedContacts,
	listContacts,
	listDeals,
	listLeads,
	listOrganizations
} from '../../src/lib/server/catalog/read.ts';
import { crmTasks, leads } from '../../src/lib/server/db/schema.ts';
import { crmAttentionCounts } from '../../src/lib/server/crm/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import { actions as crmActions } from '../../src/routes/(app)/crm/+page.server.ts';
import { actions as dealActions } from '../../src/routes/(app)/crm/deal/+page.server.ts';
import { actions as leadActions } from '../../src/routes/(app)/crm/lead/+page.server.ts';
import { actions as organizationActions } from '../../src/routes/(app)/crm/organisasi/+page.server.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const submit = (action: (event: never) => unknown, fields: Record<string, string>) => {
		const body = new FormData();
		for (const [name, value] of Object.entries(fields)) body.set(name, value);
		body.set('idempotencyKey', crypto.randomUUID());
		const event = {
			request: new Request('http://localhost/form', { method: 'POST', body }),
			locals: {
				session: { userId: created.userId, workspaceId: created.workspaceId },
				withWorkspace: run
			}
		};
		return action(event as never) as Promise<{
			done?: string;
			status?: number;
			data?: { message?: string; fields?: string[] };
		}>;
	};
	return { ...created, run, submit };
}

async function withContact(label: string) {
	const t = await tenant(label);
	await t.submit(crmActions.createContact, {
		name: 'Sari',
		businessName: 'Warung Sari',
		phone: '0812 3456 7890',
		email: 'sari@example.com'
	});
	const [contact] = await t.run(listContacts);
	return { t, contact };
}

describe('kontak: ubah', () => {
	it('mengubah isian, menghapus isian yang dikosongkan, dan menaikkan version', async () => {
		const { t, contact } = await withContact('crm-ubah');
		const result = await t.submit(crmActions.updateContact, {
			contactId: contact.id,
			version: String(contact.version),
			name: 'Sari Dewi',
			phone: '0899 1111 2222'
		});
		expect(result.done).toContain('Sari Dewi');
		const [after] = await t.run(listContacts);
		expect(after).toMatchObject({
			name: 'Sari Dewi',
			phoneE164: '+6289911112222',
			businessName: null,
			email: null,
			version: contact.version + 1
		});
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('menolak version usang tanpa mengubah data', async () => {
		const { t, contact } = await withContact('crm-usang');
		const fields = { contactId: contact.id, name: 'Baru', version: String(contact.version) };
		await t.submit(crmActions.updateContact, fields);
		const stale = await t.submit(crmActions.updateContact, { ...fields, name: 'Bentrok' });
		expect(stale.status).toBe(422);
		expect(stale.data?.message).toContain('sudah berubah');
		expect((await t.run(listContacts))[0].name).toBe('Baru');
	});

	it('menolak isian tidak valid dan kontak milik tenant lain', async () => {
		const { t, contact } = await withContact('crm-valid-a');
		const other = await tenant('crm-valid-b');
		const invalid = await t.submit(crmActions.updateContact, {
			contactId: contact.id,
			version: String(contact.version),
			name: 'Sari',
			phone: 'abc'
		});
		expect(invalid.status).toBe(400);
		expect(invalid.data?.fields).toContain('phone');
		const foreign = await other.submit(crmActions.updateContact, {
			contactId: contact.id,
			version: String(contact.version),
			name: 'Dibajak'
		});
		expect(foreign.status).toBe(409);
		expect((await t.run(listContacts))[0].name).toBe('Sari');
	});
});

describe('kontak: arsipkan', () => {
	it('menyembunyikan kontak dari daftar dan tidak bisa diarsipkan atau diubah lagi', async () => {
		const { t, contact } = await withContact('crm-arsip');
		const archived = await t.submit(crmActions.archiveContact, {
			contactId: contact.id,
			version: String(contact.version)
		});
		expect(archived.done).toContain('Sari');
		expect(await t.run(listContacts)).toHaveLength(0);
		const again = await t.submit(crmActions.archiveContact, {
			contactId: contact.id,
			version: String(contact.version + 1)
		});
		expect(again.status).toBe(422);
		const edit = await t.submit(crmActions.updateContact, {
			contactId: contact.id,
			version: String(contact.version + 1),
			name: 'Hantu'
		});
		expect(edit.status).toBe(422);
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('menampilkan kontak diarsipkan dan mengembalikannya ke daftar', async () => {
		const { t, contact } = await withContact('crm-pulih');
		const other = await tenant('crm-pulih-lain');
		await t.submit(crmActions.archiveContact, {
			contactId: contact.id,
			version: String(contact.version)
		});
		const [archived] = await t.run((db) => listContacts(db, '', true));
		expect(archived).toMatchObject({ id: contact.id, version: contact.version + 1 });
		expect(await t.run(countArchivedContacts)).toBe(1);
		const foreign = await other.submit(crmActions.restoreContact, {
			contactId: contact.id,
			version: String(archived.version)
		});
		expect(foreign.status).toBe(409);
		const restored = await t.submit(crmActions.restoreContact, {
			contactId: contact.id,
			version: String(archived.version)
		});
		expect(restored.done).toContain('Sari');
		expect(await t.run(listContacts)).toMatchObject([
			{ id: contact.id, version: contact.version + 2 }
		]);
		expect(await t.run(countArchivedContacts)).toBe(0);
		const again = await t.submit(crmActions.restoreContact, {
			contactId: contact.id,
			version: String(contact.version + 2)
		});
		expect(again.status).toBe(422);
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});
});

describe('kontak: pencarian', () => {
	it('mencari di nama, usaha, nomor, dan email tanpa membedakan huruf besar', async () => {
		const t = await tenant('crm-cari');
		await t.submit(crmActions.createContact, {
			name: 'Budi',
			businessName: 'Toko 100% Murah',
			phone: '0811 000 111',
			email: 'budi@mail.test'
		});
		await t.submit(crmActions.createContact, { name: 'Sari', email: 'sari@example.com' });
		const names = async (term: string) =>
			(await t.run((db) => listContacts(db, term))).map((c) => c.name);
		expect(await names('')).toEqual(['Budi', 'Sari']);
		expect(await names('BUD')).toEqual(['Budi']);
		expect(await names('example.com')).toEqual(['Sari']);
		expect(await names('+62811')).toEqual(['Budi']);
		expect(await names('100%')).toEqual(['Budi']);
		expect(await names('%')).toEqual(['Budi']);
		expect(await names('tidak ada')).toEqual([]);
	});
});

async function withOrganization(label: string) {
	const t = await tenant(label);
	await t.submit(organizationActions.createOrganization, {
		name: 'Toko Maju',
		industry: 'Retail',
		website: 'maju.example'
	});
	const [organization] = await t.run(listOrganizations);
	return { t, organization };
}

describe('organisasi: ubah', () => {
	it('mengubah isian, menghapus isian yang dikosongkan, dan menaikkan version', async () => {
		const { t, organization } = await withOrganization('org-ubah');
		const result = await t.submit(organizationActions.updateOrganization, {
			organizationId: organization.id,
			version: String(organization.version),
			name: 'Toko Makmur',
			industry: 'Grosir'
		});
		expect(result.done).toContain('Toko Makmur');
		const [after] = await t.run(listOrganizations);
		expect(after).toMatchObject({
			name: 'Toko Makmur',
			industry: 'Grosir',
			website: null,
			version: organization.version + 1
		});
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('menolak version usang dan organisasi milik tenant lain', async () => {
		const { t, organization } = await withOrganization('org-usang-a');
		const other = await tenant('org-usang-b');
		const fields = {
			organizationId: organization.id,
			name: 'Baru',
			version: String(organization.version)
		};
		expect((await other.submit(organizationActions.updateOrganization, fields)).status).toBe(409);
		await t.submit(organizationActions.updateOrganization, fields);
		const stale = await t.submit(organizationActions.updateOrganization, {
			...fields,
			name: 'Bentrok'
		});
		expect(stale.status).toBe(422);
		expect((await t.run(listOrganizations))[0].name).toBe('Baru');
	});
});

describe('organisasi: arsipkan dan jumlah kontak', () => {
	it('menghitung kontak aktif saja, lalu menyembunyikan organisasi tanpa menghapus kontak', async () => {
		const { t, organization } = await withOrganization('org-arsip');
		for (const name of ['Sari', 'Budi']) {
			await t.submit(crmActions.createContact, { name, organizationId: organization.id });
		}
		const [sari] = await t.run((db) => listContacts(db, 'Sari'));
		await t.submit(crmActions.archiveContact, {
			contactId: sari.id,
			version: String(sari.version)
		});
		expect((await t.run(listOrganizations))[0].contactCount).toBe(1);
		const archived = await t.submit(organizationActions.archiveOrganization, {
			organizationId: organization.id,
			version: String(organization.version)
		});
		expect(archived.done).toContain('Toko Maju');
		expect(await t.run(listOrganizations)).toHaveLength(0);
		expect(await t.run(listContacts)).toHaveLength(1);
		const again = await t.submit(organizationActions.archiveOrganization, {
			organizationId: organization.id,
			version: String(organization.version + 1)
		});
		expect(again.status).toBe(422);
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});
});

async function withLead(label: string) {
	const t = await tenant(label);
	await t.submit(leadActions.createLead, {
		name: 'Dewi',
		businessName: 'Katering Dewi',
		phone: '0877 1234 5678',
		source: 'instagram'
	});
	const [lead] = await t.run(listLeads);
	return { t, lead };
}

describe('lead', () => {
	it('dibuat berstatus baru dengan nomor E.164 dan terisolasi per tenant', async () => {
		const { t, lead } = await withLead('lead-buat');
		const other = await tenant('lead-lain');
		expect(lead).toMatchObject({ status: 'baru', phoneE164: '+6287712345678', version: 1 });
		expect(await other.run(listLeads)).toHaveLength(0);
		const invalid = await t.submit(leadActions.createLead, { name: 'Salah', email: 'bukan-email' });
		expect(invalid.status).toBe(400);
		expect(invalid.data?.fields).toContain('email');
	});

	it('mengubah status dengan cek version dan menolak status tak dikenal', async () => {
		const { t, lead } = await withLead('lead-status');
		const changed = await t.submit(leadActions.setStatus, {
			leadId: lead.id,
			version: String(lead.version),
			status: 'tertarik'
		});
		expect(changed.done).toContain('Dewi');
		expect((await t.run(listLeads))[0]).toMatchObject({ status: 'tertarik', version: 2 });
		const stale = await t.submit(leadActions.setStatus, {
			leadId: lead.id,
			version: '1',
			status: 'dihubungi'
		});
		expect(stale.status).toBe(422);
		const unknown = await t.submit(leadActions.setStatus, {
			leadId: lead.id,
			version: '2',
			status: 'menang'
		});
		expect(unknown.status).toBe(400);
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('dikonversi menjadi kontak sekali saja dan keluar dari daftar lead', async () => {
		const { t, lead } = await withLead('lead-konversi');
		const converted = await t.submit(leadActions.convertLead, {
			leadId: lead.id,
			version: String(lead.version)
		});
		expect(converted.done).toContain('Dewi');
		expect(await t.run(listLeads)).toHaveLength(0);
		const [contact] = await t.run(listContacts);
		expect(contact).toMatchObject({
			name: 'Dewi',
			businessName: 'Katering Dewi',
			phoneE164: '+6287712345678',
			source: 'instagram'
		});
		const again = await t.submit(leadActions.convertLead, {
			leadId: lead.id,
			version: String(lead.version + 1)
		});
		expect(again.status).toBe(422);
		const status = await t.submit(leadActions.setStatus, {
			leadId: lead.id,
			version: String(lead.version + 1),
			status: 'baru'
		});
		expect(status.status).toBe(422);
		expect(await t.run(listContacts)).toHaveLength(1);
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('tidak bisa diubah atau dikonversi oleh tenant lain', async () => {
		const { t, lead } = await withLead('lead-milik-a');
		const other = await tenant('lead-milik-b');
		const fields = { leadId: lead.id, version: String(lead.version) };
		expect((await other.submit(leadActions.convertLead, fields)).status).toBe(422);
		expect((await other.submit(leadActions.setStatus, { ...fields, status: 'baru' })).status).toBe(
			422
		);
		expect(await other.run(listContacts)).toHaveLength(0);
		expect(await t.run(listLeads)).toHaveLength(1);
	});
});

describe('deal', () => {
	it('dibuat di tahap kualifikasi dengan nilai rupiah dan terhubung ke kontak', async () => {
		const { t, contact } = await withContact('deal-buat');
		const result = await t.submit(dealActions.createDeal, {
			title: 'Katering kantor',
			contactId: contact.id,
			valueIdr: 'Rp 2.500.000',
			expectedCloseDate: '2027-01-15'
		});
		expect(result.done).toContain('Katering kantor');
		const [deal] = await t.run(listDeals);
		expect(deal).toMatchObject({
			title: 'Katering kantor',
			stage: 'kualifikasi',
			valueIdr: 2500000,
			expectedCloseDate: '2027-01-15',
			contactName: 'Sari',
			version: 1
		});
		const invalid = await t.submit(dealActions.createDeal, {
			title: 'Salah',
			expectedCloseDate: '2027-13-45'
		});
		expect(invalid.status).toBe(400);
		expect(invalid.data?.fields).toContain('expectedCloseDate');
	});

	it('menolak kontak milik tenant lain', async () => {
		const { contact } = await withContact('deal-kontak-a');
		const other = await tenant('deal-kontak-b');
		const result = await other.submit(dealActions.createDeal, {
			title: 'Curang',
			contactId: contact.id
		});
		expect(result.status).toBe(409);
		expect(await other.run(listDeals)).toHaveLength(0);
	});

	it('pindah tahap dengan cek version, alasan wajib saat kalah, dan alasan dihapus saat dibuka lagi', async () => {
		const t = await tenant('deal-tahap');
		await t.submit(dealActions.createDeal, { title: 'Pesanan seragam' });
		const [deal] = await t.run(listDeals);
		const move = (version: number, fields: Record<string, string>) =>
			t.submit(dealActions.moveStage, { dealId: deal.id, version: String(version), ...fields });

		expect((await move(1, { stage: 'penawaran' })).done).toContain('Pesanan seragam');
		expect((await move(1, { stage: 'negosiasi' })).status).toBe(422);
		expect((await move(2, { stage: 'penawaran' })).status).toBe(422);
		expect((await move(2, { stage: 'tidak-ada' })).status).toBe(400);

		const noReason = await move(2, { stage: 'kalah' });
		expect(noReason.status).toBe(400);
		expect(noReason.data?.fields).toContain('lostReason');
		await move(2, { stage: 'kalah', lostReason: 'Harga terlalu tinggi' });
		expect(await t.run(listDeals)).toMatchObject([
			{ stage: 'kalah', lostReason: 'Harga terlalu tinggi', version: 3 }
		]);

		await move(3, { stage: 'negosiasi', lostReason: 'Sisa isian lama' });
		expect(await t.run(listDeals)).toMatchObject([
			{ stage: 'negosiasi', lostReason: null, version: 4 }
		]);
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('konversi lead bisa sekaligus membuat deal untuk kontak barunya', async () => {
		const { t, lead } = await withLead('deal-konversi');
		const missingTitle = await t.submit(leadActions.convertLead, {
			leadId: lead.id,
			version: String(lead.version),
			dealValueIdr: '1000000'
		});
		expect(missingTitle.status).toBe(400);
		expect(missingTitle.data?.fields).toContain('dealTitle');
		expect(await t.run(listContacts)).toHaveLength(0);

		const converted = await t.submit(leadActions.convertLead, {
			leadId: lead.id,
			version: String(lead.version),
			dealTitle: 'Katering Dewi',
			dealValueIdr: '1.000.000'
		});
		expect(converted.done).toContain('deal');
		expect(await t.run(listDeals)).toMatchObject([
			{ title: 'Katering Dewi', stage: 'kualifikasi', valueIdr: 1000000, contactName: 'Dewi' }
		]);
		const [row] = await t.run((db) =>
			db.select({ dealId: leads.convertedDealId }).from(leads).where(eq(leads.id, lead.id))
		);
		expect(row.dealId).toBe((await t.run(listDeals))[0].id);
	});
});

describe('deal: risiko agen dan nilai rupiah', () => {
	it('agen menutup deal (menang atau kalah) hanya lewat persetujuan, tahap lain langsung', async () => {
		const t = await tenant('deal-risiko');
		await t.submit(dealActions.createDeal, { title: 'Katering kantor' });
		const [deal] = await t.run(listDeals);
		const agentMove = (params: Record<string, unknown>) =>
			t.run((db) =>
				submitProposal(
					db,
					{ workspaceId: t.workspaceId, actor: { type: 'agent', id: null } },
					{
						actionType: 'deal.move_stage',
						params: { dealId: deal.id, version: deal.version, ...params },
						idempotencyKey: crypto.randomUUID()
					}
				)
			);
		const open = await agentMove({ stage: 'penawaran' });
		expect(open).toMatchObject({ kind: 'executed' });
		const won = await agentMove({ stage: 'menang' });
		expect(won).toMatchObject({ kind: 'pending', proposal: { riskClass: 'R2' } });
		const lost = await agentMove({ stage: 'kalah', lostReason: 'Harga' });
		expect(lost).toMatchObject({ kind: 'pending', proposal: { riskClass: 'R2' } });
		expect((await t.run(listDeals))[0].stage).toBe('penawaran');
	});

	it('menolak nilai rupiah yang bukan angka bulat', async () => {
		const t = await tenant('deal-rupiah');
		for (const valueIdr of ['abc', '-500', '1.500.000,50']) {
			const result = await t.submit(dealActions.createDeal, { title: 'Salah', valueIdr });
			expect(result.status).toBe(400);
			expect(result.data?.fields).toContain('valueIdr');
		}
		expect(await t.run(listDeals)).toHaveLength(0);
	});
});

describe('kontak: kanal dan sumber dari formulir', () => {
	it('menyimpan kanal lain, mempertahankan sumber lama yang tidak diubah, dan menghapus kanal yang dikosongkan', async () => {
		const { t, contact } = await withContact('crm-kanal');
		await database.admin.query(
			"UPDATE contacts SET source = 'pameran Jakarta 2025' WHERE id = $1",
			[contact.id]
		);
		const kept = await t.submit(crmActions.updateContact, {
			contactId: contact.id,
			version: String(contact.version),
			name: 'Sari',
			phone: '0812 3456 7890',
			source: 'pameran Jakarta 2025',
			sourceBefore: 'pameran Jakarta 2025',
			instagram: '@Warung.Sari'
		});
		expect(kept.done).toContain('Sari');
		const [withChannel] = await t.run((db) => listContacts(db));
		expect(withChannel.source).toBe('pameran Jakarta 2025');
		expect(withChannel.channels.map((channel) => [channel.kind, channel.value])).toEqual(
			expect.arrayContaining([['instagram', 'warung.sari']])
		);

		const cleared = await t.submit(crmActions.updateContact, {
			contactId: contact.id,
			version: String(withChannel.version),
			name: 'Sari',
			phone: '0812 3456 7890',
			source: 'rekomendasi',
			sourceBefore: 'pameran Jakarta 2025',
			instagramBefore: 'warung.sari'
		});
		expect(cleared.done).toContain('Sari');
		const [after] = await t.run((db) => listContacts(db));
		expect(after.source).toBe('rekomendasi');
		expect(after.channels.map((channel) => channel.kind).sort()).toEqual(['whatsapp']);

		const invalid = await t.submit(crmActions.updateContact, {
			contactId: contact.id,
			version: String(after.version),
			name: 'Sari',
			telepon: 'kantor'
		});
		expect(invalid.status).toBe(400);
		expect(invalid.data?.fields).toEqual(['telepon']);
	});
});

describe('penanda perhatian CRM', () => {
	it('menghitung tugas terbuka, lead baru, dan percakapan masuk menunggu balasan per workspace', async () => {
		const a = await tenant('crm-perhatian-a');
		const b = await tenant('crm-perhatian-b');
		expect(await a.run(crmAttentionCounts)).toEqual({ tasks: 0, newLeads: 0, replies: 0 });

		await a.run(async (db) => {
			await db.insert(crmTasks).values([
				{ workspaceId: a.workspaceId, title: 'Hubungi Sari', status: 'terbuka' },
				{ workspaceId: a.workspaceId, title: 'Kirim penawaran', status: 'terbuka' },
				{
					workspaceId: a.workspaceId,
					title: 'Sudah beres',
					status: 'selesai',
					completedAt: new Date()
				}
			]);
			await db.insert(leads).values([
				{ workspaceId: a.workspaceId, name: 'Calon baru', status: 'baru' },
				{ workspaceId: a.workspaceId, name: 'Sudah dihubungi', status: 'dihubungi' }
			]);
			await db.execute(sql`
				INSERT INTO crm_conversations (workspace_id, channel, peer, last_direction, status)
				VALUES
					(${a.workspaceId}, 'whatsapp', '+6281111', 'masuk', 'terbuka'),
					(${a.workspaceId}, 'whatsapp', '+6282222', 'keluar', 'terbuka'),
					(${a.workspaceId}, 'whatsapp', '+6283333', 'masuk', 'selesai')
			`);
		});

		expect(await a.run(crmAttentionCounts)).toEqual({ tasks: 2, newLeads: 1, replies: 1 });
		expect(await b.run(crmAttentionCounts)).toEqual({ tasks: 0, newLeads: 0, replies: 0 });
	});
});
