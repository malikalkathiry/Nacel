import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { hashPassword } from '../../src/lib/server/auth/password.ts';

export const minPasswordLength = 10;

export function workspaceSlug(workspaceName: string) {
	const base = workspaceName
		.normalize('NFKD')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 40);
	return `${base || 'toko'}-${randomBytes(3).toString('hex')}`;
}

export async function createAccount(
	admin: pg.Pool,
	app: pg.Pool,
	input: { email: string; name: string; workspaceName: string; password: string }
) {
	if (input.password.length < minPasswordLength) {
		throw new Error(`Kata sandi minimal ${minPasswordLength} karakter`);
	}
	const { rows } = await admin.query<{ id: string }>(
		'INSERT INTO users (email, name, email_verified) VALUES ($1, $2, true) RETURNING id',
		[input.email.trim(), input.name.trim()]
	);
	const userId = rows[0].id;
	try {
		await admin.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [
			userId,
			await hashPassword(input.password)
		]);
		const slug = workspaceSlug(input.workspaceName);
		const created = await app.query<{ id: string }>(
			'SELECT create_workspace_for_user($1, $2, $3, NULL, false) AS id',
			[userId, input.workspaceName.trim(), slug]
		);
		return { userId, workspaceId: created.rows[0].id, slug };
	} catch (error) {
		await admin.query('DELETE FROM user_credentials WHERE user_id = $1', [userId]);
		await admin.query('DELETE FROM users WHERE id = $1', [userId]);
		throw error;
	}
}
