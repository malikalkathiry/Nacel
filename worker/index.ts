import { hostname } from 'node:os';
import { PgBoss } from 'pg-boss';
import pg from 'pg';
import { createHermesClient, type HermesClient } from './hermes.ts';
import { defaultTiming, executeRun, type RunTiming } from './run.ts';

const queue = 'agent-run';

export type WorkerOptions = {
	databaseUrl: string;
	hermes: HermesClient;
	enabled: () => boolean;
	concurrency?: number;
	workerId?: string;
	timing?: RunTiming;
	pollMs?: number;
	reapMs?: number;
};

export async function startWorker(options: WorkerOptions) {
	const workerId = options.workerId ?? `${hostname()}-${process.pid}`;
	const pool = new pg.Pool({ connectionString: options.databaseUrl, max: 3 });
	const boss = new PgBoss({ connectionString: options.databaseUrl, max: 3, createSchema: false });
	boss.on('error', (error) => console.error('pg-boss', error.message));
	await boss.start();
	await boss.createQueue(queue, { policy: 'short' });

	await boss.work<{ runId: string }>(
		queue,
		{ localConcurrency: options.concurrency ?? 2, pollingIntervalSeconds: 1 },
		async ([job]) => {
			if (!options.enabled()) return;
			await executeRun({
				pool,
				hermes: options.hermes,
				runId: job.data.runId,
				workerId,
				timing: options.timing ?? defaultTiming
			});
		}
	);

	const dispatch = async () => {
		if (!options.enabled()) return;
		const queued = await pool.query<{ run_id: string }>(
			'SELECT run_id FROM list_queued_agent_runs(10)'
		);
		for (const row of queued.rows) {
			await boss.send(
				queue,
				{ runId: row.run_id },
				{
					singletonKey: row.run_id,
					retryLimit: 0,
					expireInSeconds: 150
				}
			);
		}
	};
	const reap = () => pool.query('SELECT reap_stale_agent_runs()');

	const dispatcher = setInterval(
		() => void dispatch().catch((e: Error) => console.error('dispatch', e.message)),
		options.pollMs ?? 1000
	);
	const reaper = setInterval(
		() => void reap().catch((e: Error) => console.error('reaper', e.message)),
		options.reapMs ?? 30_000
	);

	return {
		async stop() {
			clearInterval(dispatcher);
			clearInterval(reaper);
			await boss.stop({ graceful: true, timeout: 130_000 });
			await pool.end();
		}
	};
}

if (import.meta.main) {
	const required = (name: string) => {
		const value = process.env[name];
		if (!value) throw new Error(`${name} belum diisi`);
		return value;
	};
	const worker = await startWorker({
		databaseUrl: required('WORKER_DATABASE_URL'),
		hermes: createHermesClient({
			url: required('HERMES_API_URL'),
			apiKey: required('HERMES_API_KEY'),
			portCookie: process.env.HERMES_PORT_COOKIE
		}),
		enabled: () => process.env.AGENT_GLOBAL_ENABLED !== 'false'
	});
	const shutdown = () => void worker.stop().then(() => process.exit(0));
	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
	console.log('Worker Nacel siap');
}
