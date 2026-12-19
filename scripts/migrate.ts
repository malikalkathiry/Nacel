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

if (command === 'roles') {
	await run(required('ADMIN_DATABASE_URL'), (client) =>
		bootstrapRoles(client, {
			migrator: required('NACEL_MIGRATOR_PASSWORD'),
			app: required('NACEL_APP_PASSWORD'),
			worker: required('NACEL_WORKER_PASSWORD')
		})
	);
	console.log('Peran nacel_migrator, nacel_app, dan nacel_worker siap');
} else if (command === 'up') {
	const applied = await run(required('MIGRATOR_DATABASE_URL'), applyMigrations);
	console.log(
		applied.length ? `Migrasi diterapkan: ${applied.join(', ')}` : 'Tidak ada migrasi baru'
	);
} else {
	console.error('Pemakaian: node scripts/migrate.ts roles|up');
	process.exit(1);
}
