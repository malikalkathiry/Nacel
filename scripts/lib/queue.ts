import { PgBoss } from 'pg-boss';
import type pg from 'pg';

export const queueSchema = 'pgboss';
export const queueNames = ['tenant-work'];

const grants = `
GRANT USAGE ON SCHEMA ${queueSchema} TO nacel_worker;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${queueSchema} TO nacel_worker;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${queueSchema} TO nacel_worker;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA ${queueSchema} TO nacel_worker;
`;

export async function installQueue(migratorUrl: string, migrator: pg.ClientBase) {
	const boss = new PgBoss({ connectionString: migratorUrl, schema: queueSchema });
	await boss.start();
	for (const name of queueNames) await boss.createQueue(name);
	await boss.stop();
	await migrator.query(grants);
}

export function createWorkerBoss(appUrl: string) {
	return new PgBoss({
		connectionString: appUrl,
		schema: queueSchema,
		migrate: false,
		createSchema: false
	});
}
