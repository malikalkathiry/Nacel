import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { findAction } from '../../src/lib/server/gateway/registry.ts';
import { decideAndExecute, submitProposal } from '../../src/lib/server/gateway/service.ts';
import { dateLabel } from '../../src/lib/shift/times.ts';
import { listShiftTypes, listStaff, rosterOverview } from '../../src/lib/server/shift/read.ts';
import {
	actions as rosterActions,
	load as rosterLoad
} from '../../src/routes/(app)/shift/+page.server.ts';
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

	it('menolak nama jenis shift yang sudah dipakai tanpa membedakan huruf besar', async () => {
		const { t, shiftType } = await withShiftType('jenis-nama-ganda');
		const duplicate = await t.submit(shiftTypeActions.createShiftType, {
			name: '  pagi ',
			startTime: '09:00',
			endTime: '17:00'
		});
		expect(duplicate.status).toBe(422);
		expect(duplicate.data?.message).toContain('sudah dipakai');
		await t.submit(shiftTypeActions.createShiftType, {
			name: 'Siang',
			startTime: '12:00',
			endTime: '20:00'
		});
		const rename = await t.submit(shiftTypeActions.updateShiftType, {
			shiftTypeId: shiftType.id,
			version: String(shiftType.version),
			name: 'SIANG'
		});
		expect(rename.status).toBe(422);
		expect(rename.data?.message).toContain('sudah dipakai');
		expect(await t.run(listShiftTypes)).toHaveLength(2);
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

async function withRoster(label: string) {
	const t = await tenant(label);
	await t.submit(staffActions.createStaff, { name: 'Rina' });
	await t.submit(staffActions.createStaff, { name: 'Doni' });
	for (const [name, startTime, endTime] of [
		['Pagi', '08:00', '16:00'],
		['Siang', '16:00', '22:00'],
		['Malam', '22:00', '06:00'],
		['Subuh', '05:00', '13:00']
	])
		await t.submit(shiftTypeActions.createShiftType, { name, startTime, endTime });
	const staff = await t.run(listStaff);
	const types = await t.run(listShiftTypes);
	const rina = staff.find((member) => member.name === 'Rina')!;
	const doni = staff.find((member) => member.name === 'Doni')!;
	const type = (name: string) => types.find((row) => row.name === name)!;
	const assign = (member: { id: string }, typeName: string, workDate: string) =>
		t.submit(rosterActions.assignShift, {
			staffId: member.id,
			shiftTypeId: type(typeName).id,
			workDate
		});
	const month = (value: string) => t.run((db) => rosterOverview(db, value));
	return { t, rina, doni, type, assign, month };
}

describe('roster: tambah shift', () => {
	it('membuat shift draf dengan jam disalin dari jenis shift', async () => {
		const { t, rina, assign, month } = await withRoster('roster-tambah');
		const result = await assign(rina, 'Pagi', '2026-12-21');
		expect(result.done).toContain('Rina');
		const { shifts } = await month('2026-12');
		expect(shifts).toHaveLength(1);
		expect(shifts[0]).toMatchObject({
			staffId: rina.id,
			workDate: '2026-12-21',
			startTime: '08:00:00',
			endTime: '16:00:00',
			status: 'draf'
		});
		expect((await month('2027-01')).shifts).toHaveLength(0);
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('mengizinkan beberapa shift sehari selama tidak tumpang tindih, termasuk yang saling menempel', async () => {
		const { rina, assign, month } = await withRoster('roster-split');
		expect((await assign(rina, 'Subuh', '2026-12-21')).done).toBeTruthy();
		expect((await assign(rina, 'Siang', '2026-12-21')).done).toBeTruthy();
		expect((await assign(rina, 'Malam', '2026-12-21')).done).toBeTruthy();
		expect((await month('2026-12')).shifts).toHaveLength(3);
	});

	it('menolak shift yang tumpang tindih pada hari yang sama', async () => {
		const { rina, doni, assign, month } = await withRoster('roster-tumpang');
		await assign(rina, 'Pagi', '2026-12-21');
		const clash = await assign(rina, 'Subuh', '2026-12-21');
		expect(clash.status).toBe(422);
		expect(clash.data?.message).toContain('bertabrakan');
		expect((await assign(doni, 'Subuh', '2026-12-21')).done).toBeTruthy();
		expect((await month('2026-12')).shifts).toHaveLength(2);
	});

	it('menolak shift malam yang menabrak shift pagi keesokan harinya dan sebaliknya', async () => {
		const { rina, doni, assign, month } = await withRoster('roster-malam');
		await assign(rina, 'Malam', '2026-12-21');
		const morning = await assign(rina, 'Pagi', '2026-12-22');
		expect(morning.done).toBeTruthy();
		const early = await assign(rina, 'Subuh', '2026-12-22');
		expect(early.status).toBe(422);
		expect(early.data?.message).toContain('bertabrakan');
		const sameNight = await assign(rina, 'Malam', '2026-12-21');
		expect(sameNight.status).toBe(422);

		await assign(doni, 'Subuh', '2026-12-22');
		const reverse = await assign(doni, 'Malam', '2026-12-21');
		expect(reverse.status).toBe(422);
		expect(reverse.data?.message).toContain('bertabrakan');
		expect((await month('2026-12')).shifts).toHaveLength(3);
	});

	it('memeriksa tumpang tindih lintas bulan dan lintas tahun', async () => {
		const { rina, assign, month } = await withRoster('roster-lintas-bulan');
		await assign(rina, 'Malam', '2026-12-31');
		const clash = await assign(rina, 'Subuh', '2027-01-01');
		expect(clash.status).toBe(422);
		expect((await assign(rina, 'Pagi', '2027-01-01')).done).toBeTruthy();
		expect((await month('2026-12')).shifts).toHaveLength(1);
		expect((await month('2027-01')).shifts).toHaveLength(1);
	});

	it('hanya satu dari dua penugasan paralel yang bertabrakan yang berhasil', async () => {
		const { rina, assign, month } = await withRoster('roster-paralel');
		const results = await Promise.all([
			assign(rina, 'Pagi', '2026-12-21'),
			assign(rina, 'Subuh', '2026-12-21'),
			assign(rina, 'Pagi', '2026-12-21')
		]);
		expect(results.filter((result) => result.done)).toHaveLength(1);
		expect((await month('2026-12')).shifts).toHaveLength(1);
	});

	it('menolak tanggal tidak nyata, staf atau jenis shift diarsipkan, dan data milik workspace lain', async () => {
		const { t, rina, type, assign, month } = await withRoster('roster-tolak');
		const fake = await assign(rina, 'Pagi', '2026-02-30');
		expect(fake.status).toBe(400);
		expect(fake.data?.fields).toContain('workDate');

		const [archivedType] = (await t.run(listShiftTypes)).filter((row) => row.name === 'Siang');
		await t.submit(shiftTypeActions.archiveShiftType, {
			shiftTypeId: archivedType.id,
			version: String(archivedType.version)
		});
		const typeResult = await t.submit(rosterActions.assignShift, {
			staffId: rina.id,
			shiftTypeId: type('Siang').id,
			workDate: '2026-12-21'
		});
		expect(typeResult.status).toBe(422);

		const other = await tenant('roster-tolak-asing');
		const foreign = await other.submit(rosterActions.assignShift, {
			staffId: rina.id,
			shiftTypeId: type('Pagi').id,
			workDate: '2026-12-21'
		});
		expect(foreign.status).toBe(409);
		expect((await other.run((db) => rosterOverview(db, '2026-12'))).shifts).toHaveLength(0);
		expect((await month('2026-12')).shifts).toHaveLength(0);
	});

	it('menolak staf yang diarsipkan tetapi tetap menampilkannya di bulan yang punya shift', async () => {
		const { t, rina, doni, assign, month } = await withRoster('roster-arsip-staf');
		await assign(rina, 'Pagi', '2026-12-21');
		const [row] = (await t.run(listStaff)).filter((member) => member.id === rina.id);
		await t.submit(staffActions.archiveStaff, { staffId: rina.id, version: String(row.version) });
		const blocked = await assign(rina, 'Pagi', '2026-12-22');
		expect(blocked.status).toBe(422);
		const december = await month('2026-12');
		expect(december.staff.map((member) => [member.name, member.archived])).toEqual([
			['Doni', false],
			['Rina', true]
		]);
		const january = await month('2027-01');
		expect(january.staff.map((member) => member.name)).toEqual(['Doni']);
		expect(doni.id).toBeTruthy();
	});

	it('tidak mengubah shift lama saat jam jenis shift diubah, hanya shift berikutnya', async () => {
		const { t, rina, doni, type, assign, month } = await withRoster('roster-snapshot');
		await assign(rina, 'Pagi', '2026-12-21');
		await t.submit(shiftTypeActions.updateShiftType, {
			shiftTypeId: type('Pagi').id,
			version: String(type('Pagi').version),
			startTime: '09:00',
			endTime: '17:00'
		});
		await assign(doni, 'Pagi', '2026-12-21');
		const { shifts } = await month('2026-12');
		const byStaff = (id: string) => shifts.find((shift) => shift.staffId === id)!;
		expect(byStaff(rina.id)).toMatchObject({ startTime: '08:00:00', endTime: '16:00:00' });
		expect(byStaff(doni.id)).toMatchObject({ startTime: '09:00:00', endTime: '17:00:00' });
	});
});

describe('roster: halaman', () => {
	it('memuat bulan yang diminta, bulan berjalan sebagai bawaan, dan mengabaikan bulan tidak valid', async () => {
		const { t, rina, assign } = await withRoster('roster-halaman');
		await assign(rina, 'Pagi', '2026-12-21');
		const load = (query: string) =>
			rosterLoad({
				locals: { withWorkspace: t.run },
				url: new URL(`http://localhost/shift${query}`)
			} as never) as Promise<{
				month: string;
				currentMonth: string;
				previousMonth: string;
				nextMonth: string;
				shifts: unknown[];
				activeStaff: unknown[];
				shiftTypes: unknown[];
			}>;
		const december = await load('?bulan=2026-12');
		expect(december).toMatchObject({
			month: '2026-12',
			previousMonth: '2026-11',
			nextMonth: '2027-01'
		});
		expect(december.shifts).toHaveLength(1);
		expect(december.activeStaff).toHaveLength(2);
		expect(december.shiftTypes).toHaveLength(4);
		const fallback = await load('?bulan=2026-13');
		expect(fallback.month).toBe(fallback.currentMonth);
		expect((await load('')).month).toBe(fallback.currentMonth);
	});
});

describe('roster: usulan agen', () => {
	it('shift.assign dari agen berjalan otomatis sebagai draf dan ditolak bila bertabrakan', async () => {
		const { t, rina, type, month } = await withRoster('roster-agen');
		const context = { workspaceId: t.workspaceId, actor: { type: 'agent', id: t.userId } } as const;
		const propose = (shiftType: string) =>
			t.run((db) =>
				submitProposal(db, context, {
					actionType: 'shift.assign',
					params: { staffId: rina.id, shiftTypeId: type(shiftType).id, workDate: '2026-12-21' },
					idempotencyKey: crypto.randomUUID(),
					mode: 'propose'
				})
			);
		expect((await propose('Pagi')).kind).toBe('executed');
		expect((await propose('Subuh')).kind).toBe('failed');
		expect((await month('2026-12')).shifts).toHaveLength(1);
	});
});

describe('roster: label tanggal', () => {
	it('menulis tanggal dalam bahasa Indonesia dengan nama hari', () => {
		expect(dateLabel('2026-12-21')).toBe('Senin, 21 Desember 2026');
		expect(dateLabel('2027-01-01')).toBe('Jumat, 1 Januari 2027');
	});
});

describe('roster: hapus shift', () => {
	it('menghapus shift draf dan mencatat isinya di Audit', async () => {
		const { t, rina, assign, month } = await withRoster('roster-hapus');
		await assign(rina, 'Pagi', '2026-12-21');
		const [shift] = (await month('2026-12')).shifts;
		const result = await t.submit(rosterActions.removeShift, {
			shiftId: shift.id,
			version: String(shift.version)
		});
		expect(result.done).toContain('Rina');
		expect((await month('2026-12')).shifts).toHaveLength(0);
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
		expect((await assign(rina, 'Pagi', '2026-12-21')).done).toBeTruthy();
	});

	it('menolak version usang dan shift milik workspace lain', async () => {
		const { t, rina, assign, month } = await withRoster('roster-hapus-usang');
		await assign(rina, 'Pagi', '2026-12-21');
		const [shift] = (await month('2026-12')).shifts;
		const other = await tenant('roster-hapus-asing');
		const foreign = await other.submit(rosterActions.removeShift, {
			shiftId: shift.id,
			version: String(shift.version)
		});
		expect(foreign.status).toBe(409);
		const stale = await t.submit(rosterActions.removeShift, {
			shiftId: shift.id,
			version: String(shift.version + 1)
		});
		expect(stale.status).toBe(422);
		expect((await month('2026-12')).shifts).toHaveLength(1);
	});
});

describe('roster: rilis', () => {
	async function withDrafts(label: string) {
		const fixture = await withRoster(label);
		await fixture.assign(fixture.rina, 'Pagi', '2026-12-21');
		await fixture.assign(fixture.doni, 'Malam', '2026-12-31');
		await fixture.assign(fixture.doni, 'Pagi', '2027-01-05');
		const drafts = (await fixture.month('2026-12')).shifts;
		const release = (month: string, ids: string[]) => {
			const body = new FormData();
			body.set('month', month);
			for (const id of ids) body.append('shiftIds', id);
			body.set('idempotencyKey', crypto.randomUUID());
			return rosterActions.releaseRoster({
				request: new Request('http://localhost/form', { method: 'POST', body }),
				locals: {
					session: { userId: fixture.t.userId, workspaceId: fixture.t.workspaceId },
					withWorkspace: fixture.t.run
				}
			} as never) as Promise<{ done?: string; status?: number; data?: { message?: string } }>;
		};
		return { ...fixture, drafts, release };
	}

	it('merilis semua draf satu bulan dan tidak menyentuh bulan lain', async () => {
		const { t, drafts, release, month } = await withDrafts('roster-rilis');
		const result = await release(
			'2026-12',
			drafts.map((shift) => shift.id)
		);
		expect(result.done).toContain('Desember 2026');
		expect((await month('2026-12')).shifts.map((shift) => shift.status)).toEqual([
			'dirilis',
			'dirilis'
		]);
		expect((await month('2027-01')).shifts.map((shift) => shift.status)).toEqual(['draf']);
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('menolak bulan tanpa draf, daftar draf yang tidak lengkap, dan id dari bulan lain', async () => {
		const { drafts, release, month } = await withDrafts('roster-rilis-tolak');
		const empty = await release('2026-11', [drafts[0].id]);
		expect(empty.status).toBe(422);
		const partial = await release('2026-12', [drafts[0].id]);
		expect(partial.status).toBe(422);
		expect(partial.data?.message).toContain('berubah');
		const [january] = (await month('2027-01')).shifts;
		const crossMonth = await release('2026-12', [...drafts.map((shift) => shift.id), january.id]);
		expect(crossMonth.status).toBe(422);
		const none = await release('2026-12', []);
		expect(none.status).toBe(400);
		expect((await month('2026-12')).shifts.every((shift) => shift.status === 'draf')).toBe(true);
	});

	it('tidak menyuruh menghapus shift dirilis saat penugasan baru bertabrakan dengannya', async () => {
		const { rina, assign, drafts, release } = await withDrafts('roster-rilis-bentrok');
		await release(
			'2026-12',
			drafts.map((shift) => shift.id)
		);
		const clash = await assign(rina, 'Subuh', '2026-12-21');
		expect(clash.status).toBe(422);
		expect(clash.data?.message).toContain('sudah dirilis');
		expect(clash.data?.message).not.toContain('Hapus shift itu');
	});

	it('membuat shift dirilis hanya baca: tidak bisa dihapus lewat aksi maupun langsung di basis data', async () => {
		const { t, drafts, release, month } = await withDrafts('roster-rilis-baca');
		await release(
			'2026-12',
			drafts.map((shift) => shift.id)
		);
		const [released] = (await month('2026-12')).shifts;
		const removal = await t.submit(rosterActions.removeShift, {
			shiftId: released.id,
			version: String(released.version)
		});
		expect(removal.status).toBe(422);
		expect(removal.data?.message).toContain('dirilis');
		const direct = await t.run((db) =>
			db.execute(sql`DELETE FROM shift_assignments WHERE status = 'dirilis'`)
		);
		expect(direct.rowCount).toBe(0);
		await expect(
			t.run((db) =>
				db.execute(sql`UPDATE shift_assignments SET status = 'draf' WHERE status = 'dirilis'`)
			)
		).rejects.toThrow();
		expect((await month('2026-12')).shifts).toHaveLength(2);
	});

	it('menggagalkan usulan agen yang menunggu bila ada draf baru sebelum disetujui', async () => {
		const { t, rina, assign, drafts, month } = await withDrafts('roster-rilis-basi');
		const context = { workspaceId: t.workspaceId, actor: { type: 'agent', id: t.userId } } as const;
		const proposed = await t.run((db) =>
			submitProposal(db, context, {
				actionType: 'roster.release',
				params: { month: '2026-12', shiftIds: drafts.map((shift) => shift.id) },
				idempotencyKey: crypto.randomUUID(),
				mode: 'propose'
			})
		);
		expect(proposed.kind).toBe('pending');
		if (proposed.kind !== 'pending') return;
		await assign(rina, 'Pagi', '2026-12-23');
		const decided = await decideAndExecute(
			t.run,
			{ workspaceId: t.workspaceId, actor: { type: 'user', id: t.userId } },
			{
				proposalId: proposed.proposal.id,
				decision: 'setuju',
				payloadHash: proposed.proposal.payloadHash
			}
		);
		if (decided.kind !== 'failed') throw new Error('usulan seharusnya gagal');
		expect(decided.proposal.error).toContain('berubah');
		expect((await month('2026-12')).shifts.every((shift) => shift.status === 'draf')).toBe(true);
	});

	it('mengunci shift draf dalam urutan id yang tetap supaya rilis paralel tidak saling menunggu', () => {
		const ids = [
			'ffffffff-0000-4000-8000-000000000001',
			'00000000-0000-4000-8000-000000000002',
			'aaaaaaaa-0000-4000-8000-000000000003'
		];
		const targets = findAction('roster.release')!.baseTargets!({ month: '2026-12', shiftIds: ids });
		expect(targets.map((target) => target.id)).toEqual([...ids].sort());
	});

	it('menjadikan usulan agen basi bila salah satu shift draf dihapus, dan berhasil bila tidak berubah', async () => {
		const first = await withDrafts('roster-rilis-hapus');
		const context = {
			workspaceId: first.t.workspaceId,
			actor: { type: 'agent', id: first.t.userId }
		} as const;
		const userContext = {
			workspaceId: first.t.workspaceId,
			actor: { type: 'user', id: first.t.userId }
		} as const;
		const propose = () =>
			first.t.run((db) =>
				submitProposal(db, context, {
					actionType: 'roster.release',
					params: { month: '2026-12', shiftIds: first.drafts.map((shift) => shift.id) },
					idempotencyKey: crypto.randomUUID(),
					mode: 'propose'
				})
			);
		const stale = await propose();
		if (stale.kind !== 'pending') throw new Error('usulan seharusnya menunggu');
		await first.t.submit(rosterActions.removeShift, {
			shiftId: first.drafts[0].id,
			version: String(first.drafts[0].version)
		});
		const staleResult = await decideAndExecute(first.t.run, userContext, {
			proposalId: stale.proposal.id,
			decision: 'setuju',
			payloadHash: stale.proposal.payloadHash
		});
		expect(staleResult.kind).toBe('rejected');

		const survivor = (await first.month('2026-12')).shifts;
		const fresh = await first.t.run((db) =>
			submitProposal(db, context, {
				actionType: 'roster.release',
				params: { month: '2026-12', shiftIds: survivor.map((shift) => shift.id) },
				idempotencyKey: crypto.randomUUID(),
				mode: 'propose'
			})
		);
		if (fresh.kind !== 'pending') throw new Error('usulan seharusnya menunggu');
		const approved = await decideAndExecute(first.t.run, userContext, {
			proposalId: fresh.proposal.id,
			decision: 'setuju',
			payloadHash: fresh.proposal.payloadHash
		});
		expect(approved.kind).toBe('executed');
		expect((await first.month('2026-12')).shifts[0].status).toBe('dirilis');
	});
});
