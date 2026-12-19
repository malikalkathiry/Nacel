import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { hashPassword } from '../../src/lib/server/auth/password.ts';
import { hashToken, newToken } from '../../src/lib/server/auth/tokens.ts';

export type DemoAccount = { userId: string; workspaceId: string; password: string };

export async function createDemoAccount(
	migrator: pg.ClientBase,
	input: { email: string; name: string; workspaceName: string; slug: string; password?: string }
): Promise<DemoAccount> {
	const password = input.password ?? randomBytes(9).toString('base64url');
	const { rows } = await migrator.query<{ user_id: string; workspace_id: string }>(
		'SELECT user_id, workspace_id FROM admin_create_demo_account($1, $2, $3, $4, $5)',
		[input.email, input.name, input.workspaceName, input.slug, await hashPassword(password)]
	);
	return { userId: rows[0].user_id, workspaceId: rows[0].workspace_id, password };
}

export async function issueDemoToken(
	migrator: pg.ClientBase,
	input: { workspaceId: string; userId: string; label: string; expiresAt: Date }
) {
	const token = newToken();
	const { rows } = await migrator.query<{ id: string }>(
		'SELECT admin_issue_demo_token($1, $2, $3, $4, $5) AS id',
		[input.workspaceId, input.userId, hashToken(token), input.label, input.expiresAt]
	);
	return { id: rows[0].id, token };
}
