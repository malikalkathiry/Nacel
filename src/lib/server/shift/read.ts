import { asc, isNull } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import { staffMembers } from '../db/schema.js';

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
