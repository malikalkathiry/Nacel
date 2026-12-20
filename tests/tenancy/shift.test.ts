import { describe, expect, it } from 'vitest';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import { listShiftTypes, listStaff } from '../../src/lib/server/shift/read.ts';
import { actions as shiftTypeActions } from '../../src/routes/(app)/shift/jenis/+page.server.ts';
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

async function withShiftType(label: string) {
	const t = await tenant(label);
	await t.submit(shiftTypeActions.createShiftType, {
		name: 'Pagi',
		startTime: '08:00',
		endTime: '16:00'
	});
	const [shiftType] = await t.run(listShiftTypes);
	return { t, shiftType };
}

describe('jenis shift: tambah dan ubah', () => {
	it('menyimpan jam, termasuk shift yang melewati tengah malam', async () => {
		const { t } = await withShiftType('jenis-tambah');
		const night = await t.submit(shiftTypeActions.createShiftType, {
			name: 'Malam',
			startTime: '22:00',
			endTime: '06:00'
		});
		expect(night.done).toContain('Malam');
		const rows = await t.run(listShiftTypes);
		expect(rows.map((row) => [row.name, row.startTime, row.endTime])).toEqual([
			['Pagi', '08:00:00', '16:00:00'],
			['Malam', '22:00:00', '06:00:00']
		]);
	});

	it('menolak jam sama, jam tidak valid, dan nama kosong', async () => {
		const t = await tenant('jenis-valid');
		const same = await t.submit(shiftTypeActions.createShiftType, {
			name: 'Aneh',
			startTime: '08:00',
			endTime: '08:00'
		});
		expect(same.status).toBe(400);
		expect(same.data?.fields).toContain('endTime');
		const bad = await t.submit(shiftTypeActions.createShiftType, {
			name: 'Aneh',
			startTime: '25:00',
			endTime: '08:00'
		});
		expect(bad.status).toBe(400);
		expect(bad.data?.fields).toContain('startTime');
		const blank = await t.submit(shiftTypeActions.createShiftType, {
			startTime: '08:00',
			endTime: '09:00'
		});
		expect(blank.status).toBe(400);
		expect(await t.run(listShiftTypes)).toHaveLength(0);
	});

	it('mengubah jam dan menaikkan version, menolak jam akhir yang sama dengan jam mulai', async () => {
		const { t, shiftType } = await withShiftType('jenis-ubah');
		const changed = await t.submit(shiftTypeActions.updateShiftType, {
			shiftTypeId: shiftType.id,
			version: String(shiftType.version),
			endTime: '17:00'
		});
		expect(changed.done).toContain('Pagi');
		const [after] = await t.run(listShiftTypes);
		expect(after).toMatchObject({ endTime: '17:00:00', version: shiftType.version + 1 });
		const same = await t.submit(shiftTypeActions.updateShiftType, {
			shiftTypeId: shiftType.id,
			version: String(after.version),
			endTime: '08:00'
		});
		expect(same.status).toBe(422);
		expect((await t.run(listShiftTypes))[0].endTime).toBe('17:00:00');
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('menolak version usang dan jenis shift milik workspace lain', async () => {
		const { t, shiftType } = await withShiftType('jenis-usang');
		const other = await tenant('jenis-asing');
		const fields = { shiftTypeId: shiftType.id, version: String(shiftType.version), name: 'Siang' };
		await t.submit(shiftTypeActions.updateShiftType, fields);
		const stale = await t.submit(shiftTypeActions.updateShiftType, { ...fields, name: 'Bentrok' });
		expect(stale.status).toBe(422);
		expect(stale.data?.message).toContain('sudah berubah');
		const foreign = await other.submit(shiftTypeActions.updateShiftType, {
			...fields,
			version: String(shiftType.version + 1),
			name: 'Dibajak'
		});
		expect(foreign.status).toBe(409);
		expect((await t.run(listShiftTypes))[0].name).toBe('Siang');
		expect(await other.run(listShiftTypes)).toHaveLength(0);
	});
});

describe('jenis shift: arsipkan', () => {
	it('menyembunyikan jenis shift dan tidak bisa diarsipkan atau diubah lagi', async () => {
		const { t, shiftType } = await withShiftType('jenis-arsip');
		const archived = await t.submit(shiftTypeActions.archiveShiftType, {
			shiftTypeId: shiftType.id,
			version: String(shiftType.version)
		});
		expect(archived.done).toContain('Pagi');
		expect(await t.run(listShiftTypes)).toHaveLength(0);
		const again = await t.submit(shiftTypeActions.archiveShiftType, {
			shiftTypeId: shiftType.id,
			version: String(shiftType.version + 1)
		});
		expect(again.status).toBe(422);
		const edit = await t.submit(shiftTypeActions.updateShiftType, {
			shiftTypeId: shiftType.id,
			version: String(shiftType.version + 1),
			name: 'Hantu'
		});
		expect(edit.status).toBe(422);
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});
});
