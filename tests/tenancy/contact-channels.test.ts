import { randomBytes, randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { listContacts, listLeads, listSuppliers } from '../../src/lib/server/catalog/read.ts';
import { config } from '../../src/lib/server/config.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { contactIdentities } from '../../src/lib/server/db/schema.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import { listStaff } from '../../src/lib/server/shift/read.ts';
import { createSecretsKeyRing } from '../../src/lib/server/vault/crypto.ts';
import { putSecret } from '../../src/lib/server/vault/index.ts';
import { failureCode } from '../support/errors.ts';
import { useDatabase } from '../support/database.ts';

const composio = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/server/medsos/managed-oauth.ts', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/lib/server/medsos/managed-oauth.ts')>()),
	executeComposioTool: composio
}));
vi.spyOn(config, 'oauthEnv', 'get').mockReturnValue({
	...config.oauthEnv,
	COMPOSIO_API_KEY: 'composio-test'
});

const database = useDatabase();
const ring = createSecretsKeyRing({ key: randomBytes(32).toString('base64'), version: 1 });

beforeEach(() => {
	composio.mockReset();
	composio.mockResolvedValue({ ok: true, status: 200, data: {} });
});

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const submit = (actionType: string, params: Record<string, unknown>) =>
		run((db) =>
			submitProposal(
				db,
				{ workspaceId: created.workspaceId, actor: { type: 'user', id: created.userId } },
				{ actionType, params, idempotencyKey: randomUUID(), mode: 'direct' }
			)
		);
	const connect = (kind: string) =>
		run((db) =>
			putSecret(db, { workspaceId: created.workspaceId, kind, label: 'uji', plaintext: '{}' }, ring)
		);
	return { ...created, run, submit, connect };
}

const lastComposioCall = () => composio.mock.lastCall?.[1] as unknown;

const kinds = (channels: Array<{ kind: string; value: string }>) =>
	Object.fromEntries(channels.map((channel) => [channel.kind, channel.value]));

describe('kanal per orang', () => {
	it('menyimpan dan memvalidasi tiap jenis kanal, lalu menyinkronkan saat kontak diubah', async () => {
		const t = await tenant('kanal-kontak');
		const created = await t.submit('contact.create', {
			name: 'Budi',
			phoneE164: '+6281234567890',
			email: 'Budi@Toko.ID',
			source: 'instagram',
			instagram: '@Budi.Shop',
			tiktok: 'budi_tt'
		});
		expect(created.kind).toBe('executed');
		const [contact] = await t.run((db) => listContacts(db));
		expect(kinds(contact.channels)).toEqual({
			whatsapp: '+6281234567890',
			email: 'budi@toko.id',
			instagram: 'budi.shop',
			tiktok: 'budi_tt'
		});
		expect(contact.channels.every((channel) => channel.primary && channel.verified)).toBe(true);

		for (const [field, value] of [
			['instagram', 'budi shop!'],
			['telepon', '0812 3456'],
			['phoneE164', '081234567890'],
			['source', 'Instagram ads']
		] as const) {
			const rejected = await t.submit('contact.create', { name: 'Salah', [field]: value });
			expect(rejected).toMatchObject({ kind: 'rejected', code: 'invalid_params', fields: [field] });
		}

		const updated = await t.submit('contact.update', {
			contactId: contact.id,
			version: contact.version,
			phoneE164: '+6289999999999',
			instagram: null,
			facebook: 'budi.fb'
		});
		expect(updated.kind).toBe('executed');
		const [after] = await t.run((db) => listContacts(db, 'budi.fb'));
		expect(after.version).toBe(contact.version + 1);
		expect(after.phoneE164).toBe('+6289999999999');
		expect(kinds(after.channels)).toEqual({
			whatsapp: '+6289999999999',
			email: 'budi@toko.id',
			facebook: 'budi.fb',
			tiktok: 'budi_tt'
		});
	});

	it('memindahkan kanal lead ke kontak saat dikonversi dan menyimpan email staf serta pemasok', async () => {
		const t = await tenant('kanal-lead');
		const leadOutcome = await t.submit('lead.create', {
			name: 'Dewi',
			phoneE164: '+6287712345678',
			threads: 'dewi.katering'
		});
		expect(leadOutcome).toMatchObject({ kind: 'executed' });
		const [lead] = await t.run((db) => listLeads(db));
		expect(kinds(lead.channels)).toEqual({
			whatsapp: '+6287712345678',
			threads: 'dewi.katering'
		});
		expect((await t.submit('lead.convert', { leadId: lead.id, version: lead.version })).kind).toBe(
			'executed'
		);
		const [contact] = await t.run((db) => listContacts(db));
		expect(kinds(contact.channels)).toEqual(kinds(lead.channels));

		await t.submit('staff.create', {
			name: 'Rina',
			email: 'rina@toko.id',
			telepon: '+622150001234'
		});
		const [staff] = await t.run((db) => listStaff(db));
		expect(staff.email).toBe('rina@toko.id');
		expect(kinds(staff.channels)).toEqual({ email: 'rina@toko.id', telepon: '+622150001234' });

		await t.submit('catalog.import_suppliers', {
			duplicateMode: 'skip',
			rows: [{ rowNo: 1, name: 'PT Kopi', phoneE164: '+6281100000000', instagram: 'kopi.id' }]
		});
		const [supplier] = await t.run((db) => listSuppliers(db));
		expect(kinds(supplier.channels)).toEqual({ whatsapp: '+6281100000000', instagram: 'kopi.id' });
	});

	it('kanal tidak terlihat dan tidak bisa ditautkan ke kontak tenant lain', async () => {
		const a = await tenant('kanal-iso-a');
		const b = await tenant('kanal-iso-b');
		await a.submit('contact.create', { name: 'Rahasia', phoneE164: '+6281200000001' });
		const [contactA] = await a.run((db) => listContacts(db));

		expect(await a.run((db) => db.select().from(contactIdentities))).toHaveLength(1);
		expect(await b.run((db) => db.select().from(contactIdentities))).toHaveLength(0);
		const fk = await failureCode(() =>
			b.run((db) =>
				db.insert(contactIdentities).values({
					workspaceId: b.workspaceId,
					contactId: contactA.id,
					channel: 'instagram',
					handle: 'curian'
				})
			)
		);
		expect(fk).toBe('23503');
		const rls = await failureCode(() =>
			b.run((db) =>
				db.insert(contactIdentities).values({
					workspaceId: a.workspaceId,
					contactId: contactA.id,
					channel: 'instagram',
					handle: 'curian'
				})
			)
		);
		expect(rls).toBe('42501');
	});
});

describe('kirim pesan berdasarkan kontak', () => {
	it('mengambil nomor WhatsApp dan email dari tabel kanal, bukan dari isian bebas', async () => {
		const t = await tenant('kirim-kontak');
		await t.connect('crm_whatsapp_composio');
		await t.connect('kas_gmail_composio');
		await t.submit('contact.create', {
			name: 'Sari',
			phoneE164: '+6281311112222',
			email: 'sari@contoh.id'
		});
		const [contact] = await t.run((db) => listContacts(db));

		const wa = await t.submit('whatsapp.send', { contactId: contact.id, message: 'Halo Sari' });
		expect(wa.kind).toBe('executed');
		expect(wa.kind === 'executed' && wa.proposal.summary).toContain('Sari (+6281311112222)');
		expect(lastComposioCall()).toMatchObject({
			slug: 'WHATSAPP_SEND_MESSAGE',
			arguments: { to_number: '6281311112222' }
		});

		const mail = await t.submit('gmail.send', {
			contactId: contact.id,
			subject: 'Pesanan',
			body: 'Pesananmu siap.'
		});
		expect(mail.kind).toBe('executed');
		expect(lastComposioCall()).toMatchObject({
			slug: 'GMAIL_SEND_EMAIL',
			arguments: { recipient_email: 'sari@contoh.id' }
		});

		const both = await t.submit('whatsapp.send', {
			contactId: contact.id,
			toNumber: '+6281311112222',
			message: 'Halo'
		});
		expect(both).toMatchObject({ kind: 'rejected', fields: ['contactId'] });
		const raw = await t.submit('whatsapp.send', { toNumber: '+6281399998888', message: 'Halo' });
		expect(raw.kind).toBe('executed');
		expect(composio).toHaveBeenCalledTimes(3);
	});

	it('menolak kontak milik tenant lain dan kontak tanpa kanal', async () => {
		const a = await tenant('kirim-iso-a');
		const b = await tenant('kirim-iso-b');
		await b.connect('crm_whatsapp_composio');
		await a.submit('contact.create', { name: 'Milik A', phoneE164: '+6281500000001' });
		const [contactA] = await a.run((db) => listContacts(db));
		const stolen = await b.submit('whatsapp.send', { contactId: contactA.id, message: 'Halo' });
		expect(stolen.kind).not.toBe('executed');

		await b.submit('contact.create', { name: 'Tanpa Nomor', email: 'tanpa@contoh.id' });
		const [noPhone] = await b.run((db) => listContacts(db));
		const missing = await b.submit('whatsapp.send', { contactId: noPhone.id, message: 'Halo' });
		expect(missing).toMatchObject({ kind: 'failed' });
		expect(missing.kind === 'failed' && missing.proposal.error).toContain('nomor WhatsApp');
		expect(composio).not.toHaveBeenCalled();
	});
});
