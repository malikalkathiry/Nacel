import { asc, isNull } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import { shiftTypes, staffMembers } from '../db/schema.js';

export async function listStaff(db: Database) {
	return db
		.select({
			id: staffMembers.id,
			name: staffMembers.name,
			phoneE164: staffMembers.phoneE164,
			roleTitle: staffMembers.roleTitle,
			notes: staffMembers.notes,
			version: staffMembers.version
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
