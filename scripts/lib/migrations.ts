import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'migrations');
const rolesFile = '0000_roles.sql';

export type RolePasswords = { migrator: string; app: string; worker: string };

export async function bootstrapRoles(admin: pg.ClientBase, passwords: RolePasswords) {
	await admin.query(await readFile(join(migrationsDir, rolesFile), 'utf8'));
	const roles: Array<[string, string]> = [
		['nacel_migrator', passwords.migrator],
		['nacel_app', passwords.app],
		['nacel_worker', passwords.worker]
	];
	for (const [role, password] of roles) {
		const { rows } = await admin.query<{ statement: string }>(
			'SELECT format($1, $2::text, $3::text) AS statement',
			['ALTER ROLE %I PASSWORD %L', role, password]
		);
		await admin.query(rows[0].statement);
	}
}

export async function applyMigrations(migrator: pg.ClientBase, options: { to?: string } = {}) {
	if (options.to !== undefined && !/^\d{4}$/.test(options.to)) {
		throw new Error('Batas migrasi harus berupa 4 digit angka');
	}
	await migrator.query(
		'CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())'
	);
	const applied = new Set(
		(await migrator.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map(
			(row) => row.name
		)
	);
	const pending = (await readdir(migrationsDir))
		.filter((file) => {
			if (!file.endsWith('.sql') || file === rolesFile || applied.has(file)) return false;
			if (!options.to) return true;
			const prefix = /^(\d{4})_/.exec(file)?.[1];
			return prefix !== undefined && prefix <= options.to;
		})
		.sort();
	for (const file of pending) {
		await migrator.query('BEGIN');
		try {
			await migrator.query(await readFile(join(migrationsDir, file), 'utf8'));
			await migrator.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
			await migrator.query('COMMIT');
		} catch (error) {
			await migrator.query('ROLLBACK');
			throw error;
		}
	}
	return pending;
}
