import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import type { TestProject } from 'vitest/node';
import { applyMigrations, bootstrapRoles } from '../../scripts/lib/migrations.ts';
import { installQueue } from '../../scripts/lib/queue.ts';

export type DatabaseUrls = { admin: string; migrator: string; app: string; worker: string };

declare module 'vitest' {
	export interface ProvidedContext {
		databaseUrls: DatabaseUrls;
	}
}

function freePort() {
	return new Promise<number>((resolve, reject) => {
		const server = createServer();
		server.once('error', reject);
		server.listen(0, () => {
			const { port } = server.address() as { port: number };
			server.close(() => resolve(port));
		});
	});
}

function urlFor(base: string, user: string, password: string, database: string) {
	const url = new URL(base);
	url.username = user;
	url.password = password;
	url.pathname = `/${database}`;
	return url.toString();
}

async function withClient<T>(url: string, work: (client: pg.Client) => Promise<T>) {
	const client = new pg.Client({ connectionString: url });
	await client.connect();
	try {
		return await work(client);
	} finally {
		await client.end();
	}
}

export default async function setup(project: TestProject) {
	const databaseName = `nacel_test_${randomBytes(4).toString('hex')}`;
	const passwords = {
		migrator: randomBytes(12).toString('hex'),
		app: randomBytes(12).toString('hex'),
		worker: randomBytes(12).toString('hex')
	};
	let adminBase = process.env.TEST_ADMIN_DATABASE_URL;
	let embedded: EmbeddedPostgres | undefined;
	let dataDir: string | undefined;

	if (!adminBase) {
		const port = await freePort();
		dataDir = await mkdtemp(join(tmpdir(), 'nacel-pg-'));
		embedded = new EmbeddedPostgres({
			databaseDir: dataDir,
			user: 'postgres',
			password: 'postgres',
			port,
			persistent: false,
			onLog: () => {},
			onError: () => {}
		});
		await embedded.initialise();
		await embedded.start();
		adminBase = `postgres://postgres:postgres@127.0.0.1:${port}/postgres`;
	}

	await withClient(adminBase, (client) => client.query(`CREATE DATABASE ${databaseName}`));
	const admin = urlFor(
		adminBase,
		new URL(adminBase).username,
		decodeURIComponent(new URL(adminBase).password),
		databaseName
	);
	const migrator = urlFor(adminBase, 'nacel_migrator', passwords.migrator, databaseName);
	const app = urlFor(adminBase, 'nacel_app', passwords.app, databaseName);

	await withClient(admin, (client) => bootstrapRoles(client, passwords));
	await withClient(migrator, async (client) => {
		await applyMigrations(client);
		await installQueue(migrator, client);
	});

	const worker = urlFor(adminBase, 'nacel_worker', passwords.worker, databaseName);

	project.provide('databaseUrls', { admin, migrator, app, worker });

	return async () => {
		if (embedded) {
			await embedded.stop();
			if (dataDir) await rm(dataDir, { recursive: true, force: true });
		} else {
			await withClient(adminBase, (client) =>
				client.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`)
			);
		}
	};
}
