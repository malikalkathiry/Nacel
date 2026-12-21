import pg from 'pg';
import { applyMigrations, bootstrapRoles } from './lib/migrations.ts';

function required(name: string) {
	const value = process.env[name];
	if (!value) {
		console.error(`Variabel lingkungan ${name} belum diisi`);
		process.exit(1);
	}
	return value;
}

async function run<T>(url: string, work: (client: pg.Client) => Promise<T>) {
	const client = new pg.Client({ connectionString: url });
	await client.connect();
	try {
		return await work(client);
	} finally {
		await client.end();
	}
}

const command = process.argv[2];
const extraArgs = process.argv.slice(3);

function usageError(): never {
	console.error('Pemakaian: node scripts/migrate.ts roles|up [--to NNNN]');
	process.exit(1);
}

if (command === 'roles') {
	if (extraArgs.length > 0) usageError();
	await run(required('ADMIN_DATABASE_URL'), (client) =>
		bootstrapRoles(client, {
			migrator: required('NACEL_MIGRATOR_PASSWORD'),
			app: required('NACEL_APP_PASSWORD'),
			worker: required('NACEL_WORKER_PASSWORD')
		})
	);
	console.log('Peran nacel_migrator, nacel_app, dan nacel_worker siap');
} else if (command === 'up') {
	let to: string | undefined;
	if (extraArgs.length === 2 && extraArgs[0] === '--to') {
		to = extraArgs[1];
		if (!/^\d{4}$/.test(to)) usageError();
	} else if (extraArgs.length !== 0) {
		usageError();
	}
	const applied = await run(required('MIGRATOR_DATABASE_URL'), (client) =>
		applyMigrations(client, { to })
	);
	console.log(
		applied.length ? `Migrasi diterapkan: ${applied.join(', ')}` : 'Tidak ada migrasi baru'
	);
} else {
	usageError();
}
