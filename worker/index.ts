import { createServer, type Server } from 'node:http';
import { hostname } from 'node:os';
import { fileURLToPath } from 'node:url';
import { PgBoss } from 'pg-boss';
import pg from 'pg';
import {
	digestQueue,
	recordDigest,
	startAutomationRuns,
	syncDigestSchedules,
	type DigestJob
} from './automation.ts';
import { createClaudeCodeClient } from './claude-code.ts';
import { createHermesClient, type HermesClient } from './hermes.ts';
import { runMarketplaceForWorkspaces } from './marketplace.ts';
import { executeRender } from './render.ts';
import { defaultTiming, executeRun, type RunTiming } from './run.ts';

const queue = 'agent-run';
const posterQueue = 'poster-render';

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
	automationMs?: number;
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

	await boss.createQueue(digestQueue);
	await boss.work<DigestJob>(digestQueue, { localConcurrency: 1 }, async ([job]) => {
		await recordDigest(pool, job.data);
	});
	await syncDigestSchedules(boss, pool).catch((e: Error) =>
		console.error('digest schedules', e.message)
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

	const dispatchScheduledPosts = async () => {
		const webUrl = process.env.NACEL_WEB_URL?.replace(/\/$/, '');
		const toolKey = process.env.NACEL_TOOL_KEY;
		if (!webUrl || !toolKey) return;
		const due = await pool.query<{ post_id: string; workspace_id: string }>(
			'SELECT post_id, workspace_id FROM claim_due_social_posts(5)'
		);
		for (const row of due.rows) {
			await fetch(`${webUrl}/api/medsos/publish-scheduled`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'x-nacel-tool-key': toolKey
				},
				body: JSON.stringify({ workspaceId: row.workspace_id, postId: row.post_id }),
				signal: AbortSignal.timeout(120_000)
			}).catch((e: Error) => console.error('publish scheduled', row.post_id, e.message));
		}
	};

	const runAutomation = async () => {
		if (!options.enabled()) return;
		await syncDigestSchedules(boss, pool);
		await startAutomationRuns(pool);
	};

	const checkChannelHealth = async () => {
		const webUrl = process.env.NACEL_WEB_URL?.replace(/\/$/, '');
		const toolKey = process.env.NACEL_TOOL_KEY;
		if (!webUrl || !toolKey) return;
		const due = await pool.query<{ workspace_id: string }>(
			'SELECT workspace_id FROM list_social_channel_health_workspaces()'
		);
		for (const row of due.rows) {
			await fetch(`${webUrl}/api/medsos/check-channels`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'x-nacel-tool-key': toolKey
				},
				body: JSON.stringify({ workspaceId: row.workspace_id }),
				signal: AbortSignal.timeout(60_000)
			}).catch((e: Error) => console.error('check channels', row.workspace_id, e.message));
		}
	};

	const pullInsights = async () => {
		const webUrl = process.env.NACEL_WEB_URL?.replace(/\/$/, '');
		const toolKey = process.env.NACEL_TOOL_KEY;
		if (!webUrl || !toolKey) return;
		const due = await pool.query<{ workspace_id: string }>(
			'SELECT workspace_id FROM list_social_insight_workspaces()'
		);
		for (const row of due.rows) {
			await fetch(`${webUrl}/api/medsos/pull-insights`, {
				method: 'POST',
				headers: {
					'Content-Type': 'application/json',
					'x-nacel-tool-key': toolKey
				},
				body: JSON.stringify({ workspaceId: row.workspace_id }),
				signal: AbortSignal.timeout(280_000)
			}).catch((e: Error) => console.error('pull insights', row.workspace_id, e.message));
		}
	};

	const syncMarketplaces = () => runMarketplaceForWorkspaces(pool);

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
		await pool.query('SELECT reap_stale_social_posts()');
		await recordHeartbeat();
		await pool.query('SELECT sweep_expired_proposals()');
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
	const scheduledPostDispatcher = setInterval(
		() =>
			void dispatchScheduledPosts().catch((e: Error) =>
				console.error('dispatch scheduled posts', e.message)
			),
		60_000
	);
	const automationDispatcher = setInterval(
		() => void runAutomation().catch((e: Error) => console.error('automation', e.message)),
		options.automationMs ?? 60_000
	);
	const channelHealthChecker = setInterval(
		() =>
			void checkChannelHealth().catch((e: Error) =>
				console.error('check channel health', e.message)
			),
		15 * 60_000
	);
	const insightPuller = setInterval(
		() => void pullInsights().catch((e: Error) => console.error('pull insights', e.message)),
		15 * 60_000
	);
	const marketplaceSyncer = setInterval(
		() => void syncMarketplaces().catch((e: Error) => console.error('marketplace', e.message)),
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
			clearInterval(scheduledPostDispatcher);
			clearInterval(automationDispatcher);
			clearInterval(channelHealthChecker);
			clearInterval(insightPuller);
			clearInterval(marketplaceSyncer);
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
		hermes:
			process.env.AGENT_BACKEND === 'hermes'
				? createHermesClient({
						url: required('HERMES_API_URL'),
						apiKey: required('HERMES_API_KEY'),
						portCookie: process.env.HERMES_PORT_COOKIE
					})
				: createClaudeCodeClient({
						claudeBin: process.env.CLAUDE_BIN ?? 'claude',
						pluginDir: fileURLToPath(new URL('../claude-agent', import.meta.url)),
						mcpScript: fileURLToPath(new URL('./nacel-mcp.ts', import.meta.url)),
						webUrl: required('NACEL_WEB_URL').replace(/\/$/, ''),
						toolKey: required('NACEL_TOOL_KEY')
					}),
		figcraftBin: process.env.FIGCRAFT_BIN,
		enabled: () => process.env.AGENT_GLOBAL_ENABLED !== 'false',
		healthPort: Number(process.env.WORKER_HEALTH_PORT ?? 8787)
	});
	const shutdown = () => void worker.stop().then(() => process.exit(0));
	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
	console.log('Worker Nacel siap');
}
