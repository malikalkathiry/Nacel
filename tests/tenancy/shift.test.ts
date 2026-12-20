import { describe, expect, it } from 'vitest';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import { listStaff } from '../../src/lib/server/shift/read.ts';
import { actions as staffActions } from '../../src/routes/(app)/shift/staf/+page.server.ts';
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

async function withStaff(label: string) {
	const t = await tenant(label);
	await t.submit(staffActions.createStaff, {
		name: 'Rina',
		roleTitle: 'Kasir',
		phone: '0812 3456 7890'
	});
	const [member] = await t.run(listStaff);
	return { t, member };
}

describe('staf: tambah dan ubah', () => {
	it('menambah staf, mengubah isian, menghapus isian yang dikosongkan, dan menaikkan version', async () => {
		const { t, member } = await withStaff('staf-ubah');
		expect(member).toMatchObject({ name: 'Rina', roleTitle: 'Kasir', phoneE164: '+6281234567890' });
		const result = await t.submit(staffActions.updateStaff, {
			staffId: member.id,
			version: String(member.version),
			name: 'Rina Wati'
		});
		expect(result.done).toContain('Rina Wati');
		const [after] = await t.run(listStaff);
		expect(after).toMatchObject({
			name: 'Rina Wati',
			roleTitle: null,
			phoneE164: null,
			version: member.version + 1
		});
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('menolak version usang tanpa mengubah data', async () => {
		const { t, member } = await withStaff('staf-usang');
		const fields = { staffId: member.id, name: 'Baru', version: String(member.version) };
		await t.submit(staffActions.updateStaff, fields);
		const stale = await t.submit(staffActions.updateStaff, { ...fields, name: 'Bentrok' });
		expect(stale.status).toBe(422);
		expect(stale.data?.message).toContain('sudah berubah');
		expect((await t.run(listStaff))[0].name).toBe('Baru');
	});

	it('menolak isian tidak valid dan staf milik workspace lain', async () => {
		const { t, member } = await withStaff('staf-valid-a');
		const other = await tenant('staf-valid-b');
		const invalid = await t.submit(staffActions.updateStaff, {
			staffId: member.id,
			version: String(member.version),
			name: 'Rina',
			phone: 'abc'
		});
		expect(invalid.status).toBe(400);
		expect(invalid.data?.fields).toContain('phone');
		const foreign = await other.submit(staffActions.updateStaff, {
			staffId: member.id,
			version: String(member.version),
			name: 'Dibajak'
		});
		expect(foreign.status).toBe(409);
		expect((await t.run(listStaff))[0].name).toBe('Rina');
		expect(await other.run(listStaff)).toHaveLength(0);
	});
});

describe('staf: arsipkan', () => {
	it('menyembunyikan staf dan tidak bisa diarsipkan atau diubah lagi', async () => {
		const { t, member } = await withStaff('staf-arsip');
		const archived = await t.submit(staffActions.archiveStaff, {
			staffId: member.id,
			version: String(member.version)
		});
		expect(archived.done).toContain('Rina');
		expect(await t.run(listStaff)).toHaveLength(0);
		const again = await t.submit(staffActions.archiveStaff, {
			staffId: member.id,
			version: String(member.version + 1)
		});
		expect(again.status).toBe(422);
		const edit = await t.submit(staffActions.updateStaff, {
			staffId: member.id,
			version: String(member.version + 1),
			name: 'Hantu'
		});
		expect(edit.status).toBe(422);
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});
});

describe('staf: usulan agen', () => {
	it('staff.create dari agen berjalan otomatis dan tercatat dengan usulannya', async () => {
		const t = await tenant('staf-agen');
		const outcome = await t.run((db) =>
			submitProposal(
				db,
				{ workspaceId: t.workspaceId, actor: { type: 'agent', id: t.userId } },
				{
					actionType: 'staff.create',
					params: { name: 'Doni', roleTitle: 'Barista' },
					idempotencyKey: crypto.randomUUID(),
					mode: 'propose'
				}
			)
		);
		expect(outcome.kind).toBe('executed');
		const [member] = await t.run(listStaff);
		expect(member.name).toBe('Doni');
	});

	it('usulan staff.update menjadi basi bila staf berubah sebelum dieksekusi', async () => {
		const { t, member } = await withStaff('staf-basi');
		await t.submit(staffActions.updateStaff, {
			staffId: member.id,
			version: String(member.version),
			name: 'Rina B'
		});
		const outcome = await t.run((db) =>
			submitProposal(
				db,
				{ workspaceId: t.workspaceId, actor: { type: 'agent', id: t.userId } },
				{
					actionType: 'staff.update',
					params: { staffId: member.id, version: member.version, name: 'Rina C' },
					idempotencyKey: crypto.randomUUID(),
					mode: 'propose'
				}
			)
		);
		expect(outcome.kind === 'rejected' || outcome.kind === 'failed').toBe(true);
		expect((await t.run(listStaff))[0].name).toBe('Rina B');
	});
});
