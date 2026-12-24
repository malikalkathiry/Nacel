import type pg from 'pg';
import { hashToken, newToken } from './tokens.js';
import { hashPassword, placeholderHash, verifyPassword } from './password.js';

export type Session = {
	id: string;
	userId: string;
	workspaceId: string;
	isDemo: boolean;
	expiresAt: Date;
	email: string;
	userName: string | null;
	workspaceName: string;
	mustChangePassword: boolean;
};

export type IssuedSession = { token: string; expiresAt: Date };

type ExchangeRow = { session_id: string; expires_at: Date };
type SessionRow = {
	session_id: string;
	user_id: string;
	workspace_id: string;
	is_demo: boolean;
	expires_at: Date;
	email: string;
	user_name: string | null;
	workspace_name: string;
	must_change_password: boolean;
};

export const demoSessionSeconds = 7 * 24 * 3600;
export const passwordSessionSeconds = 14 * 24 * 3600;
export const maxActiveSessionsPerDemoToken = 20;

export async function exchangeDemoToken(
	pool: pg.Pool,
	input: { token: string; userAgent: string }
): Promise<IssuedSession | null> {
	const token = newToken();
	const { rows } = await pool.query<ExchangeRow>(
		'SELECT session_id, expires_at FROM exchange_demo_token($1, $2, $3, $4, $5)',
		[
			hashToken(input.token),
			hashToken(token),
			demoSessionSeconds,
			input.userAgent,
			maxActiveSessionsPerDemoToken
		]
	);
	return rows[0] ? { token, expiresAt: rows[0].expires_at } : null;
}

export async function loginWithPassword(
	pool: pg.Pool,
	input: { email: string; password: string; userAgent: string; allowDemo: boolean }
): Promise<IssuedSession | null> {
	const { rows } = await pool.query<{
		user_id: string;
		password_hash: string;
		workspace_id: string;
		is_demo: boolean;
	}>('SELECT user_id, password_hash, workspace_id, is_demo FROM get_password_login($1)', [
		input.email
	]);
	const account = rows[0];
	const valid = await verifyPassword(input.password, account?.password_hash ?? placeholderHash);
	if (!account || !valid || (account.is_demo && !input.allowDemo)) return null;
	const token = newToken();
	const issued = await pool.query<ExchangeRow>(
		'SELECT session_id, expires_at FROM create_password_session($1, $2, $3, $4, $5)',
		[
			account.user_id,
			account.workspace_id,
			hashToken(token),
			passwordSessionSeconds,
			input.userAgent
		]
	);
	return issued.rows[0] ? { token, expiresAt: issued.rows[0].expires_at } : null;
}

export async function resolveSession(pool: pg.Pool, token: string): Promise<Session | null> {
	const { rows } = await pool.query<SessionRow>('SELECT * FROM resolve_session($1)', [
		hashToken(token)
	]);
	const row = rows[0];
	if (!row) return null;
	return {
		id: row.session_id,
		userId: row.user_id,
		workspaceId: row.workspace_id,
		isDemo: row.is_demo,
		expiresAt: row.expires_at,
		email: row.email,
		userName: row.user_name,
		workspaceName: row.workspace_name,
		mustChangePassword: row.must_change_password
	};
}

export async function revokeSession(pool: pg.Pool, token: string) {
	await pool.query('SELECT revoke_session($1)', [hashToken(token)]);
}

export async function checkRateLimit(
	pool: pg.Pool,
	rule: { scope: string; keyHash: string; limit: number; windowSeconds: number }
) {
	const { rows } = await pool.query<{ allowed: boolean; retry_after: number }>(
		'SELECT allowed, retry_after FROM check_rate_limit($1, $2, $3, $4)',
		[rule.scope, rule.keyHash, rule.limit, rule.windowSeconds]
	);
	return { allowed: rows[0].allowed, retryAfter: rows[0].retry_after };
}

export { hashPassword };

export async function renameUser(pool: pg.Pool, userId: string, name: string) {
	const { rows } = await pool.query<{ renamed: boolean }>('SELECT rename_user($1, $2) AS renamed', [
		userId,
		name
	]);
	return rows[0]?.renamed === true;
}

export type PasswordChangeResult = 'changed' | 'wrong_password' | 'no_password';

export async function changePassword(
	pool: pg.Pool,
	input: { userId: string; currentPassword: string; newPassword: string; keepSessionToken: string }
): Promise<PasswordChangeResult> {
	const { rows } = await pool.query<{ hash: string | null }>(
		'SELECT get_user_password_hash($1) AS hash',
		[input.userId]
	);
	const stored = rows[0]?.hash;
	if (!stored) return 'no_password';
	if (!(await verifyPassword(input.currentPassword, stored))) return 'wrong_password';
	const updated = await pool.query<{ changed: boolean }>(
		'SELECT set_user_password($1, $2, $3) AS changed',
		[input.userId, await hashPassword(input.newPassword), hashToken(input.keepSessionToken)]
	);
	return updated.rows[0]?.changed ? 'changed' : 'no_password';
}
