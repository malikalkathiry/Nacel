import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import EmbeddedPostgres from 'embedded-postgres';
import pg from 'pg';
import { createFirstOwner, defaultOwner } from './lib/account.ts';
import { createDemoAccount, issueDemoToken } from './lib/demo.ts';
import { applyMigrations, bootstrapRoles } from './lib/migrations.ts';

const root = join(import.meta.dirname, '..', '.embedded-postgres');
const dataDir = join(root, 'data');
const statePath = join(root, 'state.json');
const port = 54329;
const database = 'nacel_dev';

type State = { migrator: string; app: string; worker: string; demoLink?: string };

async function connect(url: string) {
	const client = new pg.Client({ connectionString: url });
	await client.connect();
	return client;
}

const fresh = !existsSync(dataDir);
await mkdir(root, { recursive: true });
const server = new EmbeddedPostgres({
	databaseDir: dataDir,
	user: 'postgres',
	password: 'postgres',
	port,
	persistent: true,
	onLog: () => {},
	onError: () => {}
});
if (fresh) await server.initialise();
await server.start();

const adminUrl = (name: string) => `postgres://postgres:postgres@127.0.0.1:${port}/${name}`;
const state: State = existsSync(statePath)
	? (JSON.parse(await readFile(statePath, 'utf8')) as State)
	: {
			migrator: randomBytes(12).toString('hex'),
			app: randomBytes(12).toString('hex'),
			worker: randomBytes(12).toString('hex')
		};

const postgres = await connect(adminUrl('postgres'));
const exists = await postgres.query('SELECT 1 FROM pg_database WHERE datname = $1', [database]);
if (exists.rowCount === 0) await postgres.query(`CREATE DATABASE ${database}`);
await postgres.end();

const admin = await connect(adminUrl(database));
await bootstrapRoles(admin, state);
await admin.end();

const roleUrl = (role: string, password: string) =>
	`postgres://${role}:${password}@127.0.0.1:${port}/${database}`;
const migrator = await connect(roleUrl('nacel_migrator', state.migrator));
await applyMigrations(migrator);

if (!state.demoLink) {
	const adminPool = new pg.Pool({ connectionString: adminUrl(database), max: 1 });
	const appPool = new pg.Pool({ connectionString: roleUrl('nacel_app', state.app), max: 1 });
	await createFirstOwner(adminPool, appPool, {});
	await Promise.all([adminPool.end(), appPool.end()]);

	const account = await createDemoAccount(migrator, {
		email: 'demo@nacel.example',
		name: 'Demo Nacel',
		workspaceName: 'Toko Demo',
		slug: 'toko-demo'
	});
	const { token } = await issueDemoToken(migrator, {
		workspaceId: account.workspaceId,
		userId: account.userId,
		label: 'dev',
		expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000)
	});
	state.demoLink = `http://localhost:5199/demo/enter#${token}`;
}
await migrator.end();

await writeFile(statePath, JSON.stringify(state));
await writeFile(
	join(root, '..', '.env.local'),
	[
		`DATABASE_URL=${roleUrl('nacel_app', state.app)}`,
		`WORKER_DATABASE_URL=${roleUrl('nacel_worker', state.worker)}`,
		'HERMES_API_URL=http://127.0.0.1:8643/v1/chat/completions',
		'HERMES_API_KEY=dev-only',
		'DEMO_LOGIN_ENABLED=true',
		`RATE_LIMIT_PEPPER=${randomBytes(12).toString('hex')}`
	].join('\n') + '\n'
);
console.log(`Database dev siap di port ${port}`);
console.log(
	`Akun pemilik lokal: ${defaultOwner.email} / ${defaultOwner.password} (wajib ganti kata sandi saat masuk pertama)`
);
console.log(`Tautan demo: ${state.demoLink}`);

function stop() {
	void server.stop().then(() => process.exit(0));
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
