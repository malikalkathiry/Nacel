import { drizzle } from 'drizzle-orm/node-postgres';
import type pg from 'pg';
import { z } from 'zod';
import * as schema from './schema';

export type Database = ReturnType<typeof createDatabase>;
export type WorkspaceContext = { userId: string; workspaceId: string };
export type NewWorkspace = { name: string; slug: string; category?: string; isDemo?: boolean };
export type UserWorkspace = {
	workspaceId: string;
	name: string;
	slug: string;
	role: string;
	isDemo: boolean;
};

export class WorkspaceAccessError extends Error {
	constructor() {
		super('Pengguna bukan anggota workspace ini');
		this.name = 'WorkspaceAccessError';
	}
}

const uuid = z.uuid();

function createDatabase(client: pg.PoolClient) {
	return drizzle(client, { schema });
}

async function inTransaction<T>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<T>) {
	const client = await pool.connect();
	let broken = false;
	try {
		await client.query('BEGIN');
		const result = await work(client);
		await client.query('COMMIT');
		return result;
	} catch (error) {
		try {
			await client.query('ROLLBACK');
		} catch {
			broken = true;
		}
		throw error;
	} finally {
		client.release(broken);
	}
}

async function applyWorkspace(client: pg.PoolClient, workspaceId: string) {
	await client.query("SELECT set_config('app.workspace_id', $1, true)", [uuid.parse(workspaceId)]);
}

export function withWorkspace<T>(
	pool: pg.Pool,
	context: WorkspaceContext,
	work: (db: Database) => Promise<T>
) {
	const userId = uuid.parse(context.userId);
	return inTransaction(pool, async (client) => {
		await applyWorkspace(client, context.workspaceId);
		const membership = await client.query<{ member: boolean }>(
			'SELECT is_workspace_member($1, $2) AS member',
			[userId, context.workspaceId]
		);
		if (!membership.rows[0]?.member) throw new WorkspaceAccessError();
		return work(createDatabase(client));
	});
}

export function withWorkspaceAsSystem<T>(
	pool: pg.Pool,
	workspaceId: string,
	work: (db: Database) => Promise<T>
) {
	return inTransaction(pool, async (client) => {
		await applyWorkspace(client, workspaceId);
		const workspace = await client.query('SELECT 1 FROM workspaces WHERE id = $1', [workspaceId]);
		if (workspace.rowCount === 0) throw new WorkspaceAccessError();
		return work(createDatabase(client));
	});
}

export async function resolveUserWorkspaces(pool: pg.Pool, userId: string) {
	const { rows } = await pool.query<{
		workspace_id: string;
		name: string;
		slug: string;
		role: string;
		is_demo: boolean;
	}>('SELECT * FROM resolve_user_workspaces($1)', [uuid.parse(userId)]);
	return rows.map((row): UserWorkspace => ({
		workspaceId: row.workspace_id,
		name: row.name,
		slug: row.slug,
		role: row.role,
		isDemo: row.is_demo
	}));
}

export async function createWorkspaceForUser(pool: pg.Pool, userId: string, input: NewWorkspace) {
	const { rows } = await pool.query<{ id: string }>(
		'SELECT create_workspace_for_user($1, $2, $3, $4, $5) AS id',
		[uuid.parse(userId), input.name, input.slug, input.category ?? null, input.isDemo ?? false]
	);
	return rows[0].id;
}
