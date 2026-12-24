import { sql } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { config } from '../../src/lib/server/config.ts';
import { receiveInbound } from '../../src/lib/server/crm/inbound.ts';
import { listConversations } from '../../src/lib/server/crm/read.ts';
import { POST } from '../../src/routes/api/crm/inbound/+server.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const send = (extra: Record<string, unknown> = {}) =>
		receiveInbound(database.app, {
			workspaceId: created.workspaceId,
			channel: 'whatsapp',
			peer: '0812 3456 7890',
			externalId: 'wamid.1',
			body: 'Halo',
			...extra
		});
	const count = async () =>
		(await run((db) => db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM crm_messages`)))
			.rows[0].n;
	return { ...created, run, send, count };
}

describe('titik masuk pesan masuk', () => {
	it('mencatat sekali walau dikirim ulang, dan isi berbeda dengan id sama tidak menimpa', async () => {
		const t = await tenant('inbound-idem');
		const first = await t.send({ peer: '+6281234567890' });
		expect(first).toMatchObject({ status: 200, body: { ok: true, duplicate: false } });
		const again = await t.send({ peer: '+6281234567890' });
		expect(again).toMatchObject({ status: 200, body: { ok: true, duplicate: true } });
		const edited = await t.send({ peer: '+6281234567890', body: 'Halo (diedit)' });
		expect(edited).toMatchObject({ status: 200, body: { ok: true, duplicate: true } });
		expect(await t.count()).toBe(1);
		const [conversation] = await t.run(listConversations);
		expect(conversation.lastBody).toBe('Halo');
	});

	it('id luar yang sama di kanal berbeda adalah pesan berbeda', async () => {
		const t = await tenant('inbound-kanal');
		await t.send({ peer: '+6281234567890' });
		await t.send({ channel: 'telepon', peer: '+6281234567890' });
		expect(await t.count()).toBe(2);
	});

	it('menolak payload cacat, kunci tak dikenal, workspace tak ada, dan alamat tak valid', async () => {
		const t = await tenant('inbound-tolak');
		expect((await t.send({ channel: 'sms' })).status).toBe(400);
		expect((await t.send({ unknown: 1 })).status).toBe(400);
		expect((await t.send({ peer: 'bukan nomor' })).status).toBe(422);
		const missing = await receiveInbound(database.app, {
			workspaceId: crypto.randomUUID(),
			channel: 'whatsapp',
			peer: '+6281234567890',
			externalId: 'x',
			body: 'Hai'
		});
		expect(missing.status).toBe(404);
		expect(await t.count()).toBe(0);
	});

	it('pesan satu workspace tidak muncul di workspace lain', async () => {
		const a = await tenant('inbound-a');
		const b = await tenant('inbound-b');
		await a.send({ peer: '+6281234567890' });
		await b.send({ peer: '+6281234567890' });
		expect(await a.count()).toBe(1);
		expect(await b.count()).toBe(1);
	});

	it('route mati bila CRM_INBOUND_KEY belum diisi', async () => {
		const key = vi.spyOn(config, 'crmInboundKey', 'get').mockReturnValue(null);
		const response = await POST({
			request: new Request('http://localhost/api/crm/inbound', {
				method: 'POST',
				headers: { 'x-nacel-crm-key': 'apa-saja' },
				body: '{}'
			})
		} as never);
		expect(response.status).toBe(503);
		key.mockRestore();
	});
});
