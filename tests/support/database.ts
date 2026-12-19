import pg from 'pg';
import { afterAll, inject } from 'vitest';
import { createDemoAccount, issueDemoToken } from '../../scripts/lib/demo.ts';
import { createWorkspaceForUser } from '../../src/lib/server/db/context';

export function useDatabase() {
	const urls = inject('databaseUrls');
	const pools: pg.Pool[] = [];

	function pool(url: string, max = 4) {
		const created = new pg.Pool({ connectionString: url, max });
		pools.push(created);
		return created;
	}

	const app = pool(urls.app);
	const admin = pool(urls.admin, 2);
	const migrator = pool(urls.migrator, 2);
	const worker = pool(urls.worker);

	afterAll(async () => {
		await Promise.all(pools.map((created) => created.end()));
	});

	async function createUser(email: string) {
		const { rows } = await admin.query<{ id: string }>(
			'INSERT INTO users (email) VALUES ($1) RETURNING id',
			[email]
		);
		return rows[0].id;
	}

	async function createTenant(label: string) {
		const userId = await createUser(`${label}-${crypto.randomUUID()}@example.invalid`);
		const workspaceId = await createWorkspaceForUser(app, userId, {
			name: `Usaha ${label}`,
			slug: `${label}-${crypto.randomUUID().slice(0, 8)}`
		});
		return { userId, workspaceId };
	}

	async function createDemoTenant(label: string, expiresInSeconds = 3600) {
		const client = await migrator.connect();
		try {
			const account = await createDemoAccount(client, {
				email: `${label}-${crypto.randomUUID()}@example.invalid`,
				name: `Demo ${label}`,
				workspaceName: `Demo ${label}`,
				slug: `${label}-${crypto.randomUUID().slice(0, 8)}`
			});
			const issued = await issueDemoToken(client, {
				workspaceId: account.workspaceId,
				userId: account.userId,
				label,
				expiresAt: new Date(Date.now() + expiresInSeconds * 1000)
			});
			return { ...account, ...issued };
		} finally {
			client.release();
		}
	}

	return { urls, app, admin, migrator, worker, createUser, createTenant, createDemoTenant };
}
