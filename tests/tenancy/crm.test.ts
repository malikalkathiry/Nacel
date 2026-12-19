import { describe, expect, it } from 'vitest';
import { listContacts, listLeads, listOrganizations } from '../../src/lib/server/catalog/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { actions as crmActions } from '../../src/routes/(app)/crm/+page.server.ts';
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
		source: 'Instagram'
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
			source: 'Instagram'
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
