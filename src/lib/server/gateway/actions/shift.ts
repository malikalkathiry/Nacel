import { and, eq, gte, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	clock,
	clockLabel,
	clockPattern,
	dateLabel,
	datePattern,
	isRealDate,
	monthBounds,
	monthLabel,
	monthPattern,
	shiftDate,
	shiftsOverlap
} from '../../../shift/times.js';
import { setPrimaryChannels, splitChannels } from '../../channels.js';
import { shiftAssignments, shiftTypes, staffMembers } from '../../db/schema.js';
import { ActionError, type ActionDefinition } from '../types.js';
import {
	define,
	extraChannelFields,
	nullableText,
	optionalText,
	phoneE164,
	provenance,
	text
} from './shared.js';

const staffCreate = define({
	type: 'staff.create',
	risk: 'R1',
	schema: z
		.object({
			name: text(120),
			phoneE164: phoneE164.optional(),
			email: z.email().max(254).optional(),
			roleTitle: optionalText(80),
			notes: optionalText(1000),
			...extraChannelFields
		})
		.strict(),
	describe: (params) => ({
		summary: `Tambah staf "${params.name}"`,
		impacts: ['Membuat satu data staf baru. Bisa diarsipkan lagi.']
	}),
	execute: async (db, params, context) => {
		const { fields, channels } = splitChannels(params);
		const [row] = await db
			.insert(staffMembers)
			.values({ workspaceId: context.workspaceId, ...fields, ...provenance(context) })
			.returning({ id: staffMembers.id, name: staffMembers.name, version: staffMembers.version });
		await setPrimaryChannels(
			db,
			context,
			{ staffId: row.id },
			{
				whatsapp: fields.phoneE164,
				email: fields.email,
				...channels
			}
		);
		return { entityType: 'staff_member', entityId: row.id, before: null, after: row };
	}
});

const staffUpdate = define({
	type: 'staff.update',
	risk: 'R1',
	schema: z
		.object({
			staffId: z.uuid(),
			version: z.number().int().min(1),
			name: text(120).optional(),
			phoneE164: phoneE164.nullable().optional(),
			email: z.email().max(254).nullable().optional(),
			roleTitle: nullableText(80),
			notes: nullableText(1000),
			...extraChannelFields
		})
		.strict(),
	baseTargets: (params) => [{ table: 'staff_members', id: params.staffId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: staffMembers.name })
			.from(staffMembers)
			.where(eq(staffMembers.id, params.staffId));
		return {
			summary: `Ubah staf "${params.name ?? row?.name ?? ''}"`,
			impacts: ['Mengubah data satu staf. Nilai sebelumnya tercatat di Audit.']
		};
	},
	execute: async (db, params, context) => {
		const { staffId, version, ...rest } = params;
		const { fields: changes, channels } = splitChannels(rest);
		const [before] = await db
			.select({ version: staffMembers.version, archivedAt: staffMembers.archivedAt })
			.from(staffMembers)
			.where(and(eq(staffMembers.workspaceId, context.workspaceId), eq(staffMembers.id, staffId)))
			.for('update');
		if (!before || before.archivedAt) throw new ActionError('Staf tidak ditemukan');
		if (before.version !== version)
			throw new ActionError('Staf sudah berubah. Muat ulang lalu coba lagi.');
		const patch = Object.fromEntries(
			Object.entries(changes).filter(([, value]) => value !== undefined)
		);
		await db
			.update(staffMembers)
			.set({ ...patch, version: sql`${staffMembers.version} + 1`, updatedAt: sql`now()` })
			.where(and(eq(staffMembers.workspaceId, context.workspaceId), eq(staffMembers.id, staffId)));
		await setPrimaryChannels(
			db,
			context,
			{ staffId },
			{
				whatsapp: changes.phoneE164,
				email: changes.email,
				...channels
			}
		);
		return {
			entityType: 'staff_member',
			entityId: staffId,
			before: { version },
			after: { version: version + 1, changed: [...Object.keys(patch), ...Object.keys(channels)] }
		};
	}
});

const staffArchive = define({
	type: 'staff.archive',
	risk: 'R1',
	schema: z.object({ staffId: z.uuid(), version: z.number().int().min(1) }).strict(),
	baseTargets: (params) => [{ table: 'staff_members', id: params.staffId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: staffMembers.name })
			.from(staffMembers)
			.where(eq(staffMembers.id, params.staffId));
		return {
			summary: `Arsipkan staf "${row?.name ?? ''}"`,
			impacts: ['Staf disembunyikan dari daftar dan tidak bisa diberi shift baru.']
		};
	},
	execute: async (db, params, context) => {
		const [before] = await db
			.select({ version: staffMembers.version, archivedAt: staffMembers.archivedAt })
			.from(staffMembers)
			.where(
				and(eq(staffMembers.workspaceId, context.workspaceId), eq(staffMembers.id, params.staffId))
			)
			.for('update');
		if (!before || before.archivedAt) throw new ActionError('Staf tidak ditemukan');
		if (before.version !== params.version)
			throw new ActionError('Staf sudah berubah. Muat ulang lalu coba lagi.');
		await db
			.update(staffMembers)
			.set({
				archivedAt: sql`now()`,
				version: sql`${staffMembers.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(staffMembers.workspaceId, context.workspaceId), eq(staffMembers.id, params.staffId))
			);
		return {
			entityType: 'staff_member',
			entityId: params.staffId,
			before: { version: before.version, archived: false },
			after: { version: before.version + 1, archived: true }
		};
	}
});

const clockTime = z.string().regex(clockPattern);

async function requireFreeShiftTypeName(
	db: Parameters<ActionDefinition['execute']>[0],
	workspaceId: string,
	name: string,
	exceptId?: string
) {
	const [taken] = await db
		.select({ id: shiftTypes.id })
		.from(shiftTypes)
		.where(
			and(
				eq(shiftTypes.workspaceId, workspaceId),
				isNull(shiftTypes.archivedAt),
				sql`lower(btrim(${shiftTypes.name})) = lower(btrim(${name}))`,
				exceptId ? ne(shiftTypes.id, exceptId) : undefined
			)
		)
		.limit(1);
	if (taken) throw new ActionError('Nama jenis shift sudah dipakai');
}

const shiftTypeCreate = define({
	type: 'shift_type.create',
	risk: 'R1',
	schema: z
		.object({ name: text(60), startTime: clockTime, endTime: clockTime })
		.strict()
		.refine((params) => params.startTime !== params.endTime, {
			path: ['endTime'],
			message: 'Jam selesai harus berbeda dari jam mulai'
		}),
	describe: (params) => ({
		summary: `Tambah jenis shift "${params.name}" ${clockLabel(params.startTime)}–${clockLabel(params.endTime)}`,
		impacts: ['Membuat satu jenis shift baru. Bisa diarsipkan lagi.']
	}),
	execute: async (db, params, context) => {
		await requireFreeShiftTypeName(db, context.workspaceId, params.name);
		const [row] = await db
			.insert(shiftTypes)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.returning({ id: shiftTypes.id, name: shiftTypes.name, version: shiftTypes.version });
		return { entityType: 'shift_type', entityId: row.id, before: null, after: row };
	}
});

const shiftTypeUpdate = define({
	type: 'shift_type.update',
	risk: 'R1',
	schema: z
		.object({
			shiftTypeId: z.uuid(),
			version: z.number().int().min(1),
			name: text(60).optional(),
			startTime: clockTime.optional(),
			endTime: clockTime.optional()
		})
		.strict(),
	baseTargets: (params) => [{ table: 'shift_types', id: params.shiftTypeId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: shiftTypes.name })
			.from(shiftTypes)
			.where(eq(shiftTypes.id, params.shiftTypeId));
		return {
			summary: `Ubah jenis shift "${params.name ?? row?.name ?? ''}"`,
			impacts: [
				'Jam baru hanya berlaku untuk shift yang ditambahkan sesudahnya. Shift yang sudah ada tidak berubah.'
			]
		};
	},
	execute: async (db, params, context) => {
		const { shiftTypeId, version, ...changes } = params;
		const [before] = await db
			.select({
				version: shiftTypes.version,
				archivedAt: shiftTypes.archivedAt,
				startTime: shiftTypes.startTime,
				endTime: shiftTypes.endTime
			})
			.from(shiftTypes)
			.where(and(eq(shiftTypes.workspaceId, context.workspaceId), eq(shiftTypes.id, shiftTypeId)))
			.for('update');
		if (!before || before.archivedAt) throw new ActionError('Jenis shift tidak ditemukan');
		if (before.version !== version)
			throw new ActionError('Jenis shift sudah berubah. Muat ulang lalu coba lagi.');
		if (
			(changes.startTime ?? clock(before.startTime)) === (changes.endTime ?? clock(before.endTime))
		)
			throw new ActionError('Jam selesai harus berbeda dari jam mulai');
		if (changes.name)
			await requireFreeShiftTypeName(db, context.workspaceId, changes.name, shiftTypeId);
		const patch = Object.fromEntries(
			Object.entries(changes).filter(([, value]) => value !== undefined)
		);
		await db
			.update(shiftTypes)
			.set({ ...patch, version: sql`${shiftTypes.version} + 1`, updatedAt: sql`now()` })
			.where(and(eq(shiftTypes.workspaceId, context.workspaceId), eq(shiftTypes.id, shiftTypeId)));
		return {
			entityType: 'shift_type',
			entityId: shiftTypeId,
			before: { version },
			after: { version: version + 1, changed: Object.keys(patch) }
		};
	}
});

const shiftTypeArchive = define({
	type: 'shift_type.archive',
	risk: 'R1',
	schema: z.object({ shiftTypeId: z.uuid(), version: z.number().int().min(1) }).strict(),
	baseTargets: (params) => [{ table: 'shift_types', id: params.shiftTypeId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: shiftTypes.name })
			.from(shiftTypes)
			.where(eq(shiftTypes.id, params.shiftTypeId));
		return {
			summary: `Arsipkan jenis shift "${row?.name ?? ''}"`,
			impacts: [
				'Jenis shift tidak bisa dipakai untuk shift baru. Shift yang sudah ada tetap tampil.'
			]
		};
	},
	execute: async (db, params, context) => {
		const [before] = await db
			.select({ version: shiftTypes.version, archivedAt: shiftTypes.archivedAt })
			.from(shiftTypes)
			.where(
				and(eq(shiftTypes.workspaceId, context.workspaceId), eq(shiftTypes.id, params.shiftTypeId))
			)
			.for('update');
		if (!before || before.archivedAt) throw new ActionError('Jenis shift tidak ditemukan');
		if (before.version !== params.version)
			throw new ActionError('Jenis shift sudah berubah. Muat ulang lalu coba lagi.');
		await db
			.update(shiftTypes)
			.set({
				archivedAt: sql`now()`,
				version: sql`${shiftTypes.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(shiftTypes.workspaceId, context.workspaceId), eq(shiftTypes.id, params.shiftTypeId))
			);
		return {
			entityType: 'shift_type',
			entityId: params.shiftTypeId,
			before: { version: before.version, archived: false },
			after: { version: before.version + 1, archived: true }
		};
	}
});

const workDate = z.string().regex(datePattern).refine(isRealDate);

const shiftAssign = define({
	type: 'shift.assign',
	risk: 'R1',
	schema: z.object({ staffId: z.uuid(), shiftTypeId: z.uuid(), workDate }).strict(),
	baseTargets: (params) => [
		{ table: 'staff_members', id: params.staffId },
		{ table: 'shift_types', id: params.shiftTypeId }
	],
	describe: async (params, db) => {
		const [member] = await db
			.select({ name: staffMembers.name })
			.from(staffMembers)
			.where(eq(staffMembers.id, params.staffId));
		const [type] = await db
			.select({ name: shiftTypes.name })
			.from(shiftTypes)
			.where(eq(shiftTypes.id, params.shiftTypeId));
		return {
			summary: `Jadwalkan ${member?.name ?? ''} shift ${type?.name ?? ''} pada ${dateLabel(params.workDate)}`,
			impacts: ['Membuat satu shift berstatus draf. Draf bisa dihapus sebelum roster dirilis.']
		};
	},
	execute: async (db, params, context) => {
		const [member] = await db
			.select({ archivedAt: staffMembers.archivedAt })
			.from(staffMembers)
			.where(
				and(eq(staffMembers.workspaceId, context.workspaceId), eq(staffMembers.id, params.staffId))
			)
			.for('update');
		if (!member || member.archivedAt) throw new ActionError('Staf tidak ditemukan');
		const [type] = await db
			.select({
				archivedAt: shiftTypes.archivedAt,
				startTime: shiftTypes.startTime,
				endTime: shiftTypes.endTime
			})
			.from(shiftTypes)
			.where(
				and(eq(shiftTypes.workspaceId, context.workspaceId), eq(shiftTypes.id, params.shiftTypeId))
			)
			.for('share');
		if (!type || type.archivedAt) throw new ActionError('Jenis shift tidak ditemukan');
		const candidate = {
			workDate: params.workDate,
			startTime: type.startTime,
			endTime: type.endTime
		};
		const neighbours = await db
			.select({
				workDate: shiftAssignments.workDate,
				startTime: shiftAssignments.startTime,
				endTime: shiftAssignments.endTime,
				status: shiftAssignments.status
			})
			.from(shiftAssignments)
			.where(
				and(
					eq(shiftAssignments.workspaceId, context.workspaceId),
					eq(shiftAssignments.staffId, params.staffId),
					gte(shiftAssignments.workDate, shiftDate(params.workDate, -1)),
					lt(shiftAssignments.workDate, shiftDate(params.workDate, 2))
				)
			);
		const clash = neighbours.find((existing) => shiftsOverlap(candidate, existing));
		if (clash) {
			const existing = `${clockLabel(clash.startTime)}–${clockLabel(clash.endTime)} pada ${dateLabel(clash.workDate)}`;
			throw new ActionError(
				clash.status === 'draf'
					? `Staf sudah punya shift ${existing} yang bertabrakan. Hapus shift itu dulu atau pilih tanggal lain.`
					: `Staf sudah punya shift ${existing} yang sudah dirilis dan bertabrakan. Pilih tanggal atau jenis shift lain.`
			);
		}
		const [row] = await db
			.insert(shiftAssignments)
			.values({
				workspaceId: context.workspaceId,
				...params,
				startTime: type.startTime,
				endTime: type.endTime,
				...provenance(context)
			})
			.returning({
				id: shiftAssignments.id,
				workDate: shiftAssignments.workDate,
				version: shiftAssignments.version
			});
		return { entityType: 'shift_assignment', entityId: row.id, before: null, after: row };
	}
});

const shiftRemove = define({
	type: 'shift.remove',
	risk: 'R1',
	schema: z.object({ shiftId: z.uuid(), version: z.number().int().min(1) }).strict(),
	baseTargets: (params) => [{ table: 'shift_assignments', id: params.shiftId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: staffMembers.name, workDate: shiftAssignments.workDate })
			.from(shiftAssignments)
			.innerJoin(
				staffMembers,
				and(
					eq(staffMembers.workspaceId, shiftAssignments.workspaceId),
					eq(staffMembers.id, shiftAssignments.staffId)
				)
			)
			.where(eq(shiftAssignments.id, params.shiftId));
		return {
			summary: `Hapus shift ${row?.name ?? ''} pada ${row?.workDate ? dateLabel(row.workDate) : ''}`,
			impacts: ['Menghapus satu shift draf. Shift yang sudah dirilis tidak bisa dihapus.']
		};
	},
	execute: async (db, params, context) => {
		const [before] = await db
			.select({
				version: shiftAssignments.version,
				status: shiftAssignments.status,
				staffId: shiftAssignments.staffId,
				workDate: shiftAssignments.workDate,
				startTime: shiftAssignments.startTime,
				endTime: shiftAssignments.endTime
			})
			.from(shiftAssignments)
			.where(
				and(
					eq(shiftAssignments.workspaceId, context.workspaceId),
					eq(shiftAssignments.id, params.shiftId)
				)
			)
			.for('update');
		if (!before) throw new ActionError('Shift tidak ditemukan');
		if (before.version !== params.version)
			throw new ActionError('Shift sudah berubah. Muat ulang lalu coba lagi.');
		if (before.status !== 'draf')
			throw new ActionError('Shift sudah dirilis dan tidak bisa dihapus');
		await db
			.delete(shiftAssignments)
			.where(
				and(
					eq(shiftAssignments.workspaceId, context.workspaceId),
					eq(shiftAssignments.id, params.shiftId)
				)
			);
		const { version, status, ...removed } = before;
		return {
			entityType: 'shift_assignment',
			entityId: params.shiftId,
			before: { version, status, ...removed },
			after: null
		};
	}
});

const rosterRelease = define({
	type: 'roster.release',
	risk: 'R2',
	schema: z
		.object({
			month: z.string().regex(monthPattern),
			shiftIds: z.array(z.uuid()).min(1).max(1000)
		})
		.strict()
		.refine((params) => new Set(params.shiftIds).size === params.shiftIds.length, {
			path: ['shiftIds']
		}),
	baseTargets: (params) =>
		[...params.shiftIds].sort().map((id) => ({ table: 'shift_assignments' as const, id })),
	describe: (params) => ({
		summary: `Rilis roster ${monthLabel(params.month)}: ${params.shiftIds.length} shift`,
		impacts: [
			'Semua shift draf bulan itu menjadi dirilis dan tidak bisa diubah atau dihapus lagi.',
			'Jadwal belum dikirim ke staf. Pengiriman ke staf belum tersedia.'
		]
	}),
	execute: async (db, params, context) => {
		const { first, nextFirst } = monthBounds(params.month);
		const drafts = await db
			.select({ id: shiftAssignments.id })
			.from(shiftAssignments)
			.where(
				and(
					eq(shiftAssignments.workspaceId, context.workspaceId),
					eq(shiftAssignments.status, 'draf'),
					gte(shiftAssignments.workDate, first),
					lt(shiftAssignments.workDate, nextFirst)
				)
			)
			.orderBy(shiftAssignments.id)
			.for('update');
		if (drafts.length === 0) throw new ActionError('Tidak ada shift draf di bulan itu');
		const requested = new Set(params.shiftIds);
		if (drafts.length !== requested.size || drafts.some((draft) => !requested.has(draft.id)))
			throw new ActionError('Draf roster bulan itu sudah berubah. Buat usulan rilis yang baru.');
		await db
			.update(shiftAssignments)
			.set({
				status: 'dirilis',
				version: sql`${shiftAssignments.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(shiftAssignments.workspaceId, context.workspaceId),
					inArray(shiftAssignments.id, params.shiftIds)
				)
			);
		return {
			entityType: 'roster',
			entityId: context.proposalId,
			before: { month: params.month, status: 'draf', shifts: drafts.length },
			after: { month: params.month, status: 'dirilis', shifts: drafts.length }
		};
	}
});

export const shiftActions: ActionDefinition[] = [
	staffCreate,
	staffUpdate,
	staffArchive,
	shiftTypeCreate,
	shiftTypeUpdate,
	shiftTypeArchive,
	shiftAssign,
	shiftRemove,
	rosterRelease
];
