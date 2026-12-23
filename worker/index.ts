import { createServer, type Server } from 'node:http';
import { hostname } from 'node:os';
import { PgBoss } from 'pg-boss';
import pg from 'pg';
import type { SecretsKeyRing } from '../src/lib/server/vault/crypto.ts';
import { createHermesClient, type HermesClient } from './hermes.ts';
import { syncImapConnectorById } from './imap.ts';
import { executeRender } from './render.ts';
import { defaultTiming, executeRun, type RunTiming } from './run.ts';
import { syncExperimentalBrowserChannel } from './social-browser.ts';

const queue = 'agent-run';
const posterQueue = 'poster-render';
const imapQueue = 'imap-sync';
const socialBrowserQueue = 'social-browser-sync';

export type WorkerOptions = {
	databaseUrl: string;
	hermes: HermesClient;
	figcraftBin?: string;
	enabled: () => boolean;
	concurrency?: number;
	workerId?: string;
	timing?: RunTiming;
	pollMs?: number;
	reapMs?: number;
	secretsKeyRing?: SecretsKeyRing;
	imapPollMs?: number;
	imapMinIntervalSeconds?: number;
	imapMaxMessages?: number;
	imapTimeoutMs?: number;
	imapAllowPlaintextForTest?: boolean;
	medsosBrowserEnabled?: () => boolean;
	medsosBrowserAllowNoSandbox?: () => boolean;
	socialBrowserPollMs?: number;
	socialBrowserMinIntervalSeconds?: number;
	socialBrowserAllowLocalhostForTest?: boolean;
	healthPort?: number;
};

const resumeGraceMs = 5 * 60_000;

export function reapGraceEndsAt(lastReapAt: number, now: number, reapMs: number, current: number) {
	return now - lastReapAt > reapMs * 3 ? now + resumeGraceMs : current;
}

export async function startWorker(options: WorkerOptions) {
	const workerId = options.workerId ?? `${hostname()}-${process.pid}`;
	const pool = new pg.Pool({
		connectionString: options.databaseUrl,
		max: 3,
		idleTimeoutMillis: 10_000,
		keepAlive: true
	});
	pool.on('error', (error) => console.error('pool', error.message));
	const boss = new PgBoss({ connectionString: options.databaseUrl, max: 3, createSchema: false });
	boss.on('error', (error) => console.error('pg-boss', error.message));
	await boss.start();
	await boss.createQueue(queue, { policy: 'short' });

	let stopped = false;
	let hermesOk = false;
	let lastErrorCode: string | null = 'belum_dicek';
	const recordHeartbeat = async () => {
		if (stopped) return;
		await pool.query('SELECT record_worker_heartbeat($1, $2, $3)', [
			workerId,
			hermesOk,
			lastErrorCode
		]);
	};

	await boss.work<{ runId: string }>(
		queue,
		{ localConcurrency: options.concurrency ?? 2, pollingIntervalSeconds: 0.5 },
		async ([job]) => {
			if (!options.enabled()) return;
			const outcome = await executeRun({
				pool,
				hermes: options.hermes,
				runId: job.data.runId,
				workerId,
				timing: options.timing ?? defaultTiming
			});
			if (outcome === 'selesai') {
				hermesOk = true;
				lastErrorCode = null;
				await recordHeartbeat().catch(() => undefined);
			} else if (outcome === 'gagal') {
				hermesOk = false;
				lastErrorCode = 'hermes_gagal';
				await recordHeartbeat().catch(() => undefined);
			}
		}
	);

	await boss.createQueue(posterQueue, { policy: 'short' });
	await boss.work<{ posterId: string }>(
		posterQueue,
		{ localConcurrency: 1, pollingIntervalSeconds: 1 },
		async ([job]) => {
			await executeRender({
				pool,
				posterId: job.data.posterId,
				workerId,
				figcraftBin: options.figcraftBin ?? 'figcraft-cli'
			});
		}
	);

	await boss.createQueue(imapQueue, { policy: 'short' });
	await boss.work<{ connectorId: string }>(
		imapQueue,
		{ localConcurrency: 1, pollingIntervalSeconds: 1 },
		async ([job]) => {
			await syncImapConnectorById(pool, job.data.connectorId, {
				keyRing: options.secretsKeyRing,
				maxMessages: options.imapMaxMessages,
				timeoutMs: options.imapTimeoutMs,
				allowPlaintextForTest: options.imapAllowPlaintextForTest
			});
		}
	);

	await boss.createQueue(socialBrowserQueue, { policy: 'short' });
	await boss.work<{ channelId: string }>(
		socialBrowserQueue,
		{ localConcurrency: 1, pollingIntervalSeconds: 1 },
		async ([job]) => {
			await syncExperimentalBrowserChannel(pool, job.data.channelId, {
				enabled: options.medsosBrowserEnabled,
				allowNoSandbox: options.medsosBrowserAllowNoSandbox,
				keyRing: options.secretsKeyRing,
				allowLocalhostForTest: options.socialBrowserAllowLocalhostForTest
			});
		}
	);

	const dispatchPosters = async () => {
		const queued = await pool.query<{ poster_id: string; version: number }>(
			'SELECT poster_id, version FROM list_queued_poster_renders(10)'
		);
		for (const row of queued.rows) {
			await boss.send(
				posterQueue,
				{ posterId: row.poster_id },
				{ singletonKey: `${row.poster_id}:${row.version}`, retryLimit: 0, expireInSeconds: 60 }
			);
		}
	};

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

	const dispatchImap = async () => {
		const minInterval = options.imapMinIntervalSeconds ?? 60;
		const due = await pool.query<{ id: string }>(
			'SELECT id FROM list_due_imap_connectors(10, $1)',
			[minInterval]
		);
		for (const row of due.rows) {
			await boss.send(
				imapQueue,
				{ connectorId: row.id },
				{ singletonKey: row.id, retryLimit: 0, expireInSeconds: 120 }
			);
		}
	};

	const dispatchSocialBrowser = async () => {
		const isBrowserEnabled =
			options.medsosBrowserEnabled ?? (() => process.env.MEDSOS_BROWSER_ENABLED === 'true');
		if (!isBrowserEnabled()) return;
		const minInterval = options.socialBrowserMinIntervalSeconds ?? 45;
		const due = await pool.query<{ id: string }>(
			'SELECT id FROM list_due_social_browser_channels(5, $1)',
			[minInterval]
		);
		for (const row of due.rows) {
			await boss.send(
				socialBrowserQueue,
				{ channelId: row.id },
				{ singletonKey: row.id, retryLimit: 0, expireInSeconds: 120 }
			);
		}
	};

	const dispatchScheduledPosts = async () => {
		const webUrl = process.env.NACEL_WEB_URL?.replace(/\/$/, '');
		const toolKey = process.env.NACEL_TOOL_KEY;
		if (!webUrl || !toolKey) return;
		const due = await pool.query<{ id: string; workspace_id: string }>(
			`SELECT id, workspace_id FROM social_posts
			 WHERE status = 'terjadwal' AND scheduled_at IS NOT NULL AND scheduled_at <= now()
			 ORDER BY scheduled_at ASC LIMIT 5`
		);
		for (const row of due.rows) {
			await fetch(`${webUrl}/api/medsos/publish-scheduled`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'x-nacel-tool-key': toolKey
				},
				body: JSON.stringify({ workspaceId: row.workspace_id, postId: row.id }),
				signal: AbortSignal.timeout(30_000)
			}).catch((e: Error) => console.error('publish scheduled', row.id, e.message));
		}
	};

	const reapMs = options.reapMs ?? 30_000;
	let lastReapAt = Date.now();
	let graceEndsAt = 0;
	const reap = async () => {
		const now = Date.now();
		graceEndsAt = reapGraceEndsAt(lastReapAt, now, reapMs, graceEndsAt);
		lastReapAt = now;
		// A resumed box sees every job queued while it slept as stale; renders run one at a time, so give the queue time to drain.
		if (now < graceEndsAt) return recordHeartbeat();
		await pool.query('SELECT reap_stale_agent_runs()');
		await pool.query('SELECT reap_stale_posters()');
		await recordHeartbeat();
	};
	await recordHeartbeat().catch(() => undefined);

	const dispatcher = setInterval(
		() => void dispatch().catch((e: Error) => console.error('dispatch', e.message)),
		options.pollMs ?? 250
	);
	const posterDispatcher = setInterval(
		() => void dispatchPosters().catch((e: Error) => console.error('dispatch poster', e.message)),
		options.pollMs ?? 1000
	);
	const imapDispatcher = setInterval(
		() => void dispatchImap().catch((e: Error) => console.error('dispatch imap', e.message)),
		options.imapPollMs ?? 60_000
	);
	const socialBrowserDispatcher = setInterval(
		() =>
			void dispatchSocialBrowser().catch((e: Error) =>
				console.error('dispatch browser', e.message)
			),
		options.socialBrowserPollMs ?? 60_000
	);
	const scheduledPostDispatcher = setInterval(
		() =>
			void dispatchScheduledPosts().catch((e: Error) =>
				console.error('dispatch scheduled posts', e.message)
			),
		60_000
	);
	const reaper = setInterval(
		() => void reap().catch((e: Error) => console.error('reaper', e.message)),
		reapMs
	);

	let healthServer: Server | null = null;
	if (options.healthPort && options.healthPort > 0) {
		healthServer = createServer((_req, res) => {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end('{"ok":true}\n');
		});
		await new Promise<void>((resolve, reject) => {
			healthServer!.once('error', reject);
			healthServer!.listen(options.healthPort, '0.0.0.0', () => {
				healthServer!.off('error', reject);
				resolve();
			});
		});
	}

	return {
		async stop() {
			stopped = true;
			clearInterval(dispatcher);
			clearInterval(posterDispatcher);
			clearInterval(imapDispatcher);
			clearInterval(socialBrowserDispatcher);
			clearInterval(scheduledPostDispatcher);
			clearInterval(reaper);
			if (healthServer) {
				const activeHealthServer = healthServer;
				await new Promise<void>((resolve) => activeHealthServer.close(() => resolve()));
			}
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
		figcraftBin: process.env.FIGCRAFT_BIN,
		enabled: () => process.env.AGENT_GLOBAL_ENABLED !== 'false',
		medsosBrowserEnabled: () => process.env.MEDSOS_BROWSER_ENABLED === 'true',
		medsosBrowserAllowNoSandbox: () => process.env.MEDSOS_BROWSER_ALLOW_NO_SANDBOX === 'true',
		healthPort: Number(process.env.WORKER_HEALTH_PORT ?? 8787)
	});
	const shutdown = () => void worker.stop().then(() => process.exit(0));
	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
	console.log('Worker Nacel siap');
}
