import { and, asc, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { channelsOf } from '../channels.js';
import type { Database } from '../db/context.js';
import { shiftAssignments, shiftTypes, staffMembers, workspaces } from '../db/schema.js';
import { monthBounds } from '../../shift/times.js';

export async function listStaff(db: Database) {
	return db
		.select({
			id: staffMembers.id,
			name: staffMembers.name,
			phoneE164: staffMembers.phoneE164,
			email: staffMembers.email,
			roleTitle: staffMembers.roleTitle,
			notes: staffMembers.notes,
			version: staffMembers.version,
			channels: channelsOf('staff_members')
		})
		.from(staffMembers)
		.where(isNull(staffMembers.archivedAt))
		.orderBy(asc(staffMembers.name), asc(staffMembers.id));
}

export async function listShiftTypes(db: Database) {
	return db
		.select({
			id: shiftTypes.id,
			name: shiftTypes.name,
			startTime: shiftTypes.startTime,
			endTime: shiftTypes.endTime,
			version: shiftTypes.version
		})
		.from(shiftTypes)
		.where(isNull(shiftTypes.archivedAt))
		.orderBy(asc(shiftTypes.startTime), asc(shiftTypes.name), asc(shiftTypes.id));
}

export async function workspaceTimezone(db: Database) {
	const [row] = await db.select({ timezone: workspaces.timezone }).from(workspaces);
	return row.timezone;
}

export async function workspaceToday(db: Database) {
	const result = await db.execute<{ today: string }>(
		sql`SELECT to_char(now() AT TIME ZONE timezone, 'YYYY-MM-DD') AS today FROM workspaces`
	);
	return result.rows[0].today;
}

export async function listShiftsInMonth(db: Database, month: string) {
	const { first, nextFirst } = monthBounds(month);
	return db
		.select({
			id: shiftAssignments.id,
			staffId: shiftAssignments.staffId,
			shiftTypeId: shiftAssignments.shiftTypeId,
			shiftTypeName: shiftTypes.name,
			workDate: shiftAssignments.workDate,
			startTime: shiftAssignments.startTime,
			endTime: shiftAssignments.endTime,
			status: shiftAssignments.status,
			version: shiftAssignments.version
		})
		.from(shiftAssignments)
		.innerJoin(
			shiftTypes,
			and(
				eq(shiftTypes.workspaceId, shiftAssignments.workspaceId),
				eq(shiftTypes.id, shiftAssignments.shiftTypeId)
			)
		)
		.where(and(gte(shiftAssignments.workDate, first), lt(shiftAssignments.workDate, nextFirst)))
		.orderBy(
			asc(shiftAssignments.workDate),
			asc(shiftAssignments.startTime),
			asc(shiftAssignments.id)
		);
}

export async function listRosterStaff(db: Database, staffIdsWithShifts: string[]) {
	return db
		.select({
			id: staffMembers.id,
			name: staffMembers.name,
			roleTitle: staffMembers.roleTitle,
			archived: sql<boolean>`${staffMembers.archivedAt} IS NOT NULL`
		})
		.from(staffMembers)
		.where(
			staffIdsWithShifts.length
				? or(isNull(staffMembers.archivedAt), inArray(staffMembers.id, staffIdsWithShifts))
				: isNull(staffMembers.archivedAt)
		)
		.orderBy(asc(staffMembers.name), asc(staffMembers.id));
}

export async function rosterOverview(db: Database, month: string) {
	const shifts = await listShiftsInMonth(db, month);
	const staff = await listRosterStaff(db, [...new Set(shifts.map((shift) => shift.staffId))]);
	return { staff, shifts };
}
