import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { useDatabase } from '../support/database.ts';

const { admin, createTenant } = useDatabase();
const migration = readFileSync('migrations/0027_shift_type_unique_name.sql', 'utf8');

describe('migrasi 0027: nama jenis shift unik', () => {
	it('mengganti nama duplikat tanpa melewati 60 karakter lalu membuat indeks unik', async () => {
		const { workspaceId } = await createTenant('mig-0027');
		await admin.query('DROP INDEX shift_types_active_name_key');
		const longName = 'N'.repeat(60);
		for (const name of ['Pagi', ' pagi', 'PAGI ', longName, longName.toLowerCase(), 'Pagi (2)']) {
			await admin.query(
				"INSERT INTO shift_types (workspace_id, name, start_time, end_time) VALUES ($1, $2, '08:00', '16:00')",
				[workspaceId, name]
			);
		}
		await admin.query(migration);
		const { rows } = await admin.query<{ name: string }>(
			'SELECT name FROM shift_types WHERE workspace_id = $1',
			[workspaceId]
		);
		expect(rows).toHaveLength(6);
		expect(rows.every((row) => row.name.length <= 60)).toBe(true);
		expect(new Set(rows.map((row) => row.name.trim().toLowerCase())).size).toBe(6);
	});
});
