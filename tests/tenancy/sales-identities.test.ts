import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { decideAndExecute, submitProposal } from '../../src/lib/server/gateway/service.ts';
import { listContactIdentities, listSalesOrders } from '../../src/lib/server/sales/read.ts';
import { actions as identityActions } from '../../src/routes/(app)/penjualan/identitas/+page.server.ts';
import { actions as stokActions } from '../../src/routes/(app)/stok/+page.server.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

type Fields = [string, string][];

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const submit = (action: (event: never) => unknown, fields: Fields) => {
		const body = new FormData();
		for (const [name, value] of fields) body.append(name, value);
		body.set('idempotencyKey', crypto.randomUUID());
		const event = {
			request: new Request('http://localhost/form', { method: 'POST', body }),
			params: {},
			locals: {
				session: { userId: created.userId, workspaceId: created.workspaceId },
				withWorkspace: run
			}
		};
		return action(event as never) as Promise<{ done?: string; status?: number }>;
	};
	const gateway = (
		actionType: string,
		params: unknown,
		options: { actor?: 'user' | 'agent'; mode?: 'direct' | 'propose' } = {}
	) =>
		run((db) =>
			submitProposal(
				db,
				{
					workspaceId: created.workspaceId,
					actor:
						options.actor === 'agent'
							? { type: 'agent', id: null }
							: { type: 'user', id: created.userId }
				},
				{
					actionType,
					params,
					idempotencyKey: crypto.randomUUID(),
					mode: options.mode ?? (options.actor === 'agent' ? 'propose' : 'direct')
				}
			)
		);
	const approve = (proposalId: string, payloadHash: string) =>
		decideAndExecute(
			run,
			{ workspaceId: created.workspaceId, actor: { type: 'user', id: created.userId } },
			{ proposalId, decision: 'setuju', payloadHash }
		);
	return { ...created, run, submit, gateway, approve };
}

describe('identitas kanal pelanggan', () => {
	it('menampilkan handle lama yang tersimpan dengan awalan @ tanpa @ ganda', async () => {
		const t = await tenant('id-legacy-at');
		const created = await t.gateway('contact.create', { name: 'Butik Rina' });
		const contactId = (
			(created as Extract<typeof created, { kind: 'executed' }>).proposal.result as {
				entityId: string;
			}
		).entityId;
		await t.run((db) =>
			db.execute(sql`
				INSERT INTO contact_identities (workspace_id, contact_id, channel, handle)
				VALUES (${t.workspaceId}, ${contactId}, 'toko', '@butikrina.id')
			`)
		);
		const [row] = await t.run((db) => listContactIdentities(db));
		expect(row.handle).toBe('butikrina.id');
	});

	it('menautkan handle tidak tersensor, menolak sensor/duplikat/kontak arsip, dan melepas tautan', async () => {
		const t = await tenant('id-crud');
		const c1 = await t.gateway('contact.create', { name: 'Budi Santoso' });
		const c2 = await t.gateway('contact.create', { name: 'Rina Wijaya' });
		const c1Id = (
			(c1 as Extract<typeof c1, { kind: 'executed' }>).proposal.result as { entityId: string }
		).entityId;
		const c2Id = (
			(c2 as Extract<typeof c2, { kind: 'executed' }>).proposal.result as { entityId: string }
		).entityId;

		const censoredStar = await t.gateway('contact_identity.link', {
			contactId: c1Id,
			channel: 'shopee',
			handle: 'budi***'
		});
		expect(censoredStar.kind).toBe('failed');

		const censoredX = await t.gateway('contact_identity.link', {
			contactId: c1Id,
			channel: 'shopee',
			handle: '0812xxxx89'
		});
		expect(censoredX.kind).toBe('failed');

		const linked = await t.submit(identityActions.link, [
			['contactId', c1Id],
			['channel', 'shopee'],
			['handle', '@Budi.Santoso_01']
		]);
		expect(linked.done).toBeTruthy();
		expect(linked.done).not.toContain('budi.santoso_01');
		expect(linked.done).toContain('****o_01');

		const list = await t.run((db) => listContactIdentities(db));
		expect(list).toHaveLength(1);
		expect(list[0]).toMatchObject({
			contactId: c1Id,
			contactName: 'Budi Santoso',
			channel: 'shopee',
			handle: 'budi.santoso_01',
			verified: true
		});

		const dupHandle = await t.gateway('contact_identity.link', {
			contactId: c2Id,
			channel: 'shopee',
			handle: 'budi.santoso_01'
		});
		expect(dupHandle.kind).toBe('failed');

		const otherChannel = await t.gateway('contact_identity.link', {
			contactId: c2Id,
			channel: 'tokopedia',
			handle: 'budi.santoso_01'
		});
		expect(otherChannel.kind).toBe('executed');

		const archived = await t.gateway('contact.archive', { contactId: c2Id, version: 1 });
		expect(archived.kind).toBe('executed');
		const archivedLink = await t.gateway('contact_identity.link', {
			contactId: c2Id,
			channel: 'whatsapp',
			handle: 'rina_wa'
		});
		expect(archivedLink.kind).toBe('failed');

		const unlinked = await t.submit(identityActions.unlink, [['identityId', list[0].id]]);
		expect(unlinked.done).toBeTruthy();
		expect(unlinked.done).not.toContain('budi.santoso_01');
		expect(unlinked.done).toContain('****o_01');
		expect(await t.run((db) => listContactIdentities(db, { channel: 'shopee' }))).toHaveLength(0);
	});

	it('menautkan otomatis buyer_handle non-tersensor saat komit impor dan melewati pembeli tersensor', async () => {
		const t = await tenant('id-autolink');
		await t.submit(stokActions.createProduct, [
			['name', 'Kaos Polos'],
			['sku', 'KAOS-01']
		]);
		const c1 = await t.gateway('contact.create', { name: 'Budi Santoso' });
		const c1Id = (
			(c1 as Extract<typeof c1, { kind: 'executed' }>).proposal.result as { entityId: string }
		).entityId;

		await t.gateway('contact_identity.link', {
			contactId: c1Id,
			channel: 'shopee',
			handle: 'budi.santoso_01'
		});

		const draft = await t.gateway('sales_import.create', {
			channel: 'shopee',
			fileName: 'autolink.csv',
			fileSha256: sha('autolink'),
			rows: [
				{
					rowNo: 1,
					externalRef: 'SHP-MATCH',
					buyerName: 'Budi Santoso',
					buyerHandle: '@Budi.Santoso_01',
					skuRaw: 'KAOS-01',
					qty: '1',
					unitPriceIdr: 50000
				},
				{
					rowNo: 2,
					externalRef: 'SHP-CENSORED',
					buyerName: 'Bu S***',
					buyerHandle: 'budi.santoso_01',
					skuRaw: 'KAOS-01',
					qty: '1',
					unitPriceIdr: 50000
				},
				{
					rowNo: 3,
					externalRef: 'SHP-UNKNOWN',
					buyerName: 'Sari',
					buyerHandle: 'sari_shop',
					skuRaw: 'KAOS-01',
					qty: '1',
					unitPriceIdr: 50000
				}
			]
		});
		const batchId = (
			(draft as Extract<typeof draft, { kind: 'executed' }>).proposal.result as { entityId: string }
		).entityId;

		const committed = await t.gateway('sales_import.commit', { batchId, mode: 'menunggu' });
		expect(committed.kind).toBe('executed');

		const orders = await t.run(listSalesOrders);
		expect(orders.find((o) => o.externalRef === 'SHP-MATCH')?.contactId).toBe(c1Id);
		expect(orders.find((o) => o.externalRef === 'SHP-CENSORED')?.contactId).toBeNull();
		expect(orders.find((o) => o.externalRef === 'SHP-UNKNOWN')?.contactId).toBeNull();
	});

	it('menegakkan isolasi lintas workspace (RLS) dan mencegah update diam-diam', async () => {
		const a = await tenant('id-iso-a');
		const b = await tenant('id-iso-b');
		const ca = await a.gateway('contact.create', { name: 'Pelanggan A' });
		const cb = await b.gateway('contact.create', { name: 'Pelanggan B' });
		const caId = (
			(ca as Extract<typeof ca, { kind: 'executed' }>).proposal.result as { entityId: string }
		).entityId;
		const cbId = (
			(cb as Extract<typeof cb, { kind: 'executed' }>).proposal.result as { entityId: string }
		).entityId;

		const linkedA = await a.gateway('contact_identity.link', {
			contactId: caId,
			channel: 'shopee',
			handle: 'sama_handle'
		});
		expect(linkedA.kind).toBe('executed');
		const identityAId = (
			(linkedA as Extract<typeof linkedA, { kind: 'executed' }>).proposal.result as {
				entityId: string;
			}
		).entityId;

		expect(await b.run((db) => listContactIdentities(db))).toHaveLength(0);

		const crossUnlink = await b.gateway('contact_identity.unlink', { identityId: identityAId });
		expect(crossUnlink.kind).toBe('rejected');
		if (crossUnlink.kind === 'rejected') expect(crossUnlink.code).toBe('not_found');

		const crossLink = await b.gateway('contact_identity.link', {
			contactId: caId,
			channel: 'shopee',
			handle: 'hacker_handle'
		});
		expect(crossLink.kind).toBe('rejected');
		if (crossLink.kind === 'rejected') expect(crossLink.code).toBe('not_found');

		const linkedB = await b.gateway('contact_identity.link', {
			contactId: cbId,
			channel: 'shopee',
			handle: 'sama_handle'
		});
		expect(linkedB.kind).toBe('executed');

		await expect(
			a.run((db) =>
				db.execute(sql`UPDATE contact_identities SET handle = 'diubah' WHERE id = ${identityAId}`)
			)
		).rejects.toThrow();

		await expect(
			a.run((db) =>
				db.execute(
					sql`UPDATE contact_identities SET contact_id = ${cbId} WHERE id = ${identityAId}`
				)
			)
		).rejects.toThrow();
	});

	it('membatalkan persetujuan R2 impor (digantikan) bila tautan identitas berubah sebelum disetujui', async () => {
		const t = await tenant('id-stale');
		await t.submit(stokActions.createProduct, [
			['name', 'Kaos Polos'],
			['sku', 'KAOS-01']
		]);
		const c1 = await t.gateway('contact.create', { name: 'Budi Santoso' });
		const c1Id = (
			(c1 as Extract<typeof c1, { kind: 'executed' }>).proposal.result as { entityId: string }
		).entityId;

		const draft1 = await t.gateway('sales_import.create', {
			channel: 'shopee',
			fileName: 'stale-link.csv',
			fileSha256: sha('stale-link'),
			rows: [
				{
					rowNo: 1,
					externalRef: 'SHP-STALE-1',
					buyerName: 'Budi Santoso',
					buyerHandle: 'budi.santoso_01',
					skuRaw: 'KAOS-01',
					qty: '1',
					unitPriceIdr: 50000
				}
			]
		});
		const batch1Id = (
			(draft1 as Extract<typeof draft1, { kind: 'executed' }>).proposal.result as {
				entityId: string;
			}
		).entityId;

		const prop1 = await t.gateway(
			'sales_import.commit',
			{ batchId: batch1Id, mode: 'menunggu' },
			{ actor: 'agent' }
		);
		expect(prop1.kind).toBe('pending');
		if (prop1.kind !== 'pending') throw new Error('harus menunggu');

		const linked = await t.gateway('contact_identity.link', {
			contactId: c1Id,
			channel: 'shopee',
			handle: 'budi.santoso_01'
		});
		expect(linked.kind).toBe('executed');
		const identityId = (
			(linked as Extract<typeof linked, { kind: 'executed' }>).proposal.result as {
				entityId: string;
			}
		).entityId;

		const decided1 = await t.approve(prop1.proposal.id, prop1.proposal.payloadHash);
		expect(decided1.kind).toBe('rejected');
		if (decided1.kind === 'rejected') expect(decided1.code).toBe('stale');
		expect(await t.run(listSalesOrders)).toHaveLength(0);

		const prop2 = await t.gateway(
			'sales_import.commit',
			{ batchId: batch1Id, mode: 'menunggu' },
			{ actor: 'agent' }
		);
		expect(prop2.kind).toBe('pending');
		if (prop2.kind !== 'pending') throw new Error('harus menunggu');

		await t.gateway('contact_identity.unlink', { identityId });
		const decided2 = await t.approve(prop2.proposal.id, prop2.proposal.payloadHash);
		expect(decided2.kind).toBe('rejected');
		if (decided2.kind === 'rejected') expect(decided2.code).toBe('stale');
		expect(await t.run(listSalesOrders)).toHaveLength(0);
	});
});
