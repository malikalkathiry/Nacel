import type pg from 'pg';
import { hashPassword } from '../../src/lib/server/auth/password.ts';
import { createWorkspaceForUser } from '../../src/lib/server/db/context.ts';

export const minPasswordLength = 10;

export async function createAccount(
	admin: pg.Pool,
	app: pg.Pool,
	input: { email: string; name: string; workspaceName: string; slug: string; password: string }
) {
	if (input.password.length < minPasswordLength) {
		throw new Error(`Kata sandi minimal ${minPasswordLength} karakter`);
	}
	const { rows } = await admin.query<{ id: string }>(
		'INSERT INTO users (email, name, email_verified) VALUES ($1, $2, true) RETURNING id',
		[input.email, input.name]
	);
	const userId = rows[0].id;
	try {
		await admin.query('INSERT INTO user_credentials (user_id, password_hash) VALUES ($1, $2)', [
			userId,
			await hashPassword(input.password)
		]);
		const workspaceId = await createWorkspaceForUser(app, userId, {
			name: input.workspaceName,
			slug: input.slug
		});
		return { userId, workspaceId };
	} catch (error) {
		await admin.query('DELETE FROM user_credentials WHERE user_id = $1', [userId]);
		await admin.query('DELETE FROM users WHERE id = $1', [userId]);
		throw error;
	}
}
