import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { applyMigrations } from '../../scripts/lib/migrations.ts';
import { createHermesClient } from '../../worker/hermes.ts';
import { startWorker } from '../../worker/index.ts';
import { classifyWorkerHeartbeat } from '../../src/lib/connections/connectors.ts';
import { listConnectionsOverview } from '../../src/lib/server/connections/read.ts';
import { createWorkspaceForUser, withWorkspace } from '../../src/lib/server/db/context.ts';
import { cashAccounts, proposals, workspaceConnectors } from '../../src/lib/server/db/schema.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import {
	decideAndExecute,
	submitProposal,
	type GatewayContext
} from '../../src/lib/server/gateway/service.ts';
import {
	listSelectablePosters,
	listSocialChannels,
	listSocialPosts
} from '../../src/lib/server/medsos/read.ts';
import { actions } from '../../src/routes/(app)/koneksi/+page.server.ts';
import { useDatabase } from '../support/database.ts';
import { failureCode } from '../support/errors.ts';

const database = useDatabase();
const servers: ReturnType<typeof createServer>[] = [];

afterAll(async () => {
	await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
});

async function setupTenant(label: string) {
	const created = await database.createTenant(label);
	const user = { type: 'user' as const, id: created.userId };
	const agent = { type: 'agent' as const, id: null };
	const context = (actor: typeof user | typeof agent): GatewayContext => ({
		workspaceId: created.workspaceId,
		actor
	});
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);

	return {
		...created,
		user,
		agent,
		run,
		submit: (actor: typeof user | typeof agent, actionType: string, params: unknown) =>
			run((db) =>
				submitProposal(db, context(actor), {
					actionType,
					params,
					idempotencyKey: crypto.randomUUID(),
					mode: actor.type === 'user' ? 'direct' : 'propose'
				})
			),
		approve: (proposalId: string, payloadHash: string) =>
			decideAndExecute(run, context(user), {
				proposalId,
				decision: 'setuju',
				payloadHash
			}),
		postAction: (handler: (event: never) => unknown, fields: Record<string, string>) => {
			const form = new FormData();
			form.set('idempotencyKey', crypto.randomUUID());
			for (const [k, v] of Object.entries(fields)) form.set(k, v);
			return handler({
				request: new Request('http://localhost/koneksi', { method: 'POST', body: form }),
				locals: { session: created, withWorkspace: run }
			} as never);
		}
	};
}

describe('koneksi dan detak jantung worker', () => {
	it('mengisolasi hak tulis worker_heartbeats dan mencatat detak jantung startWorker secara jujur', async () => {
		const a = await setupTenant('hb-a');

		const directReadErr = await failureCode(() =>
			database.app.query('SELECT * FROM worker_heartbeats')
		);
		expect(directReadErr).toBe('42501');

		const directInsertErr = await failureCode(() =>
			database.app.query("INSERT INTO worker_heartbeats (worker_id) VALUES ('palsu')")
		);
		expect(directInsertErr).toBe('42501');

		const appCallErr = await failureCode(() =>
			database.app.query("SELECT record_worker_heartbeat('app-spoof', true, NULL)")
		);
		expect(appCallErr).toBe('42501');

		await database.worker.query("SELECT record_worker_heartbeat('worker-uji', true, NULL)");
		const latest = await a.run((db) => listConnectionsOverview(db));
		expect(latest.health.workerId).toBe('worker-uji');
		expect(latest.health.workerState).toBe('aktif');
		expect(latest.health.hermesState).toBe('sehat');

		const staleClass = classifyWorkerHeartbeat(
			{
				lastSeenAt: new Date(Date.now() - 120_000),
				hermesOk: false,
				lastErrorCode: 'hermes_gagal'
			},
			Date.now()
		);
		expect(staleClass.workerState).toBe('tertunda');
		expect(staleClass.hermesState).toBe('bermasalah');

		const offlineClass = classifyWorkerHeartbeat(
			{
				lastSeenAt: new Date(Date.now() - 400_000),
				hermesOk: false,
				lastErrorCode: 'belum_dicek'
			},
			Date.now()
		);
		expect(offlineClass.workerState).toBe('tidak_aktif');
		expect(offlineClass.hermesState).toBe('belum_dicek');

		const server = createServer((_req, res) => {
			res.writeHead(200, { 'Content-Type': 'text/event-stream' });
			res.write('data: {"choices":[{"delta":{"content":"Siap"}}]}\n\n');
			res.write('data: [DONE]\n\n');
			res.end();
		});
		servers.push(server);
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
		const { port } = server.address() as AddressInfo;

		const worker = await startWorker({
			databaseUrl: database.urls.worker,
			workerId: 'worker-live-hb',
			hermes: createHermesClient({
				url: `http://127.0.0.1:${port}/v1/chat/completions`,
				apiKey: 'test-key'
			}),
			enabled: () => false,
			pollMs: 250,
			reapMs: 500
		});
		try {
			const live = await a.run((db) => listConnectionsOverview(db));
			expect(live.health.workerId).toBe('worker-live-hb');
			expect(live.health.workerState).toBe('aktif');
			expect(live.health.hermesState).toBe('belum_dicek');
		} finally {
			await worker.stop();
		}
	});

	it('mengisolasi workspace_connectors, menolak FK silang & GRANT terlarang, serta menegakkan R2/stale approval', async () => {
		const a = await setupTenant('conn-a');
		const b = await setupTenant('conn-b');

		const [accA] = await a.run((db) =>
			db
				.insert(cashAccounts)
				.values({
					workspaceId: a.workspaceId,
					name: 'BCA Utama A',
					accountType: 'bank',
					accountNumberLast4: '8899',
					openingBalanceIdr: 100000,
					createdByType: 'user',
					createdById: a.userId
				})
				.returning()
		);
		const [accB] = await b.run((db) =>
			db
				.insert(cashAccounts)
				.values({
					workspaceId: b.workspaceId,
					name: 'Mandiri B',
					accountType: 'bank',
					openingBalanceIdr: 50000,
					createdByType: 'user',
					createdById: b.userId
				})
				.returning()
		);

		const crossFk = await failureCode(() =>
			b.run((db) =>
				db.insert(workspaceConnectors).values({
					workspaceId: b.workspaceId,
					cashAccountId: accA.id,
					senderFilter: '@bca.co.id',
					effectiveFrom: '2026-12-01'
				})
			)
		);
		expect(crossFk).toBe('23503');

		const invalidSender = await a.submit(a.user, 'connector.configure_bank_email', {
			cashAccountId: accA.id,
			senderFilter: 'bukan-domain',
			effectiveFrom: '2026-12-01'
		});
		expect(invalidSender.kind).toBe('rejected');

		const invalidMailbox = await a.submit(a.user, 'connector.configure_bank_email', {
			cashAccountId: accA.id,
			senderFilter: '@bca.co.id',
			mailboxHint: 'ab',
			effectiveFrom: '2026-12-01'
		});
		expect(invalidMailbox).toMatchObject({
			kind: 'rejected',
			code: 'invalid_params',
			fields: ['mailboxHint']
		});

		const uiSave = (await a.postAction(actions.configureBankEmail, {
			cashAccountId: accA.id,
			senderFilter: '@bca.co.id',
			mailboxHint: 'Mutasi BCA Toko',
			effectiveFrom: '2026-12-01'
		})) as { done?: string };
		expect(uiSave.done).toContain('BCA Utama A');

		const overviewA = await a.run((db) => listConnectionsOverview(db));
		const overviewB = await b.run((db) => listConnectionsOverview(db));
		expect(overviewA.connectors).toHaveLength(1);
		expect(overviewA.connectors[0]).toMatchObject({
			cashAccountId: accA.id,
			senderFilter: '@bca.co.id',
			mailboxHint: 'Mutasi BCA Toko',
			status: 'menunggu_server',
			version: 1
		});
		expect(overviewB.connectors).toEqual([]);

		const connectorId = overviewA.connectors[0].id;
		const delErr = await failureCode(() =>
			a.run((db) => db.delete(workspaceConnectors).where(eq(workspaceConnectors.id, connectorId)))
		);
		expect(delErr).toBe('42501');

		const moveAccErr = await failureCode(() =>
			a.run((db) =>
				db.execute(
					sql`UPDATE workspace_connectors SET cash_account_id = ${accB.id} WHERE id = ${connectorId}`
				)
			)
		);
		expect(moveAccErr).toBe('42501');

		const agentDisable = await a.submit(a.agent, 'connector.set_status', {
			connectorId,
			status: 'nonaktif'
		});
		expect(agentDisable.kind).toBe('executed');

		const uiReactivate = (await a.postAction(actions.setStatus, {
			connectorId,
			status: 'menunggu_server'
		})) as { done?: string };
		expect(uiReactivate.done).toContain('Menunggu IMAP');

		const agentReactivate = await a.submit(a.agent, 'connector.set_status', {
			connectorId,
			status: 'menunggu_server'
		});
		expect(agentReactivate.kind).toBe('pending');
		if (agentReactivate.kind !== 'pending') throw new Error('expected pending');

		const archived = await a.submit(a.user, 'cash_account.archive', { accountId: accA.id });
		expect(archived.kind).toBe('executed');

		const staleReactivate = await a.approve(
			agentReactivate.proposal.id,
			agentReactivate.proposal.payloadHash
		);
		expect(staleReactivate).toMatchObject({ kind: 'rejected', code: 'stale' });
		const [reactivateProp] = await a.run((db) =>
			db
				.select({ status: proposals.status })
				.from(proposals)
				.where(eq(proposals.id, agentReactivate.proposal.id))
		);
		expect(reactivateProp.status).toBe('digantikan');

		const crossConfigure = await a.submit(a.agent, 'connector.configure_bank_email', {
			cashAccountId: accB.id,
			senderFilter: '@bankmandiri.co.id',
			effectiveFrom: '2026-12-05'
		});
		expect(crossConfigure.kind).toBe('rejected');

		const concurrentSave = await b.submit(b.agent, 'connector.configure_bank_email', {
			cashAccountId: accB.id,
			senderFilter: 'notifikasi@bankmandiri.co.id',
			effectiveFrom: '2026-12-05'
		});
		expect(concurrentSave.kind).toBe('pending');

		const archiveB = await b.submit(b.user, 'cash_account.archive', { accountId: accB.id });
		expect(archiveB.kind).toBe('executed');
		const staleB = await b.approve(
			concurrentSave.kind === 'pending' ? concurrentSave.proposal.id : '',
			concurrentSave.kind === 'pending' ? concurrentSave.proposal.payloadHash : ''
		);
		expect(staleB.kind).toBe('rejected');
		if (staleB.kind === 'rejected') expect(staleB.code).toBe('stale');

		const [propRow] = await b.run((db) =>
			db
				.select({ status: proposals.status })
				.from(proposals)
				.where(
					eq(proposals.id, concurrentSave.kind === 'pending' ? concurrentSave.proposal.id : '')
				)
		);
		expect(propRow.status).toBe('digantikan');
		expect(await a.run((db) => verifyAuditChain(db))).toMatchObject({ valid: true });
	});

	it('menghapus objek MCP lewat migrasi 0042 secara idempoten dan menolak jika tabel masih berisi baris', async () => {
		const a = await setupTenant('drop-mcp-guard');
		const dropSql = await readFile(
			join(process.cwd(), 'migrations', '0042_drop_mcp_connectors.sql'),
			'utf8'
		);
		const recreateSql = await readFile(
			join(process.cwd(), 'migrations', '0039_mcp_connectors.sql'),
			'utf8'
		);

		const stateRes = await database.migrator.query<{
			table_name: string | null;
			fn_count: string;
		}>(
			`SELECT
				to_regclass('public.workspace_mcp_tokens')::text AS table_name,
				(SELECT count(*)::text FROM pg_proc WHERE proname IN ('create_mcp_token', 'revoke_mcp_token', 'resolve_mcp_token')) AS fn_count`
		);
		expect(stateRes.rows[0]).toEqual({ table_name: null, fn_count: '0' });

		const client = await database.migrator.connect();
		try {
			await client.query('BEGIN');
			await client.query(dropSql);
			await client.query(recreateSql);
			await client.query('SAVEPOINT before_insert');
			await client.query('SET LOCAL ROLE nacel_gate');
			await client.query(
				`INSERT INTO workspace_mcp_tokens (workspace_id, label, scope, token_prefix, token_hash, created_by, expires_at)
				 VALUES ($1, 'Token Uji', 'read', 'nmcp_test01', $2, $3, now() + interval '1 day')`,
				[a.workspaceId, 'a'.repeat(64), a.userId]
			);
			await client.query('RESET ROLE');

			await client.query('SAVEPOINT before_guarded_drop');
			await expect(client.query(dropSql)).rejects.toThrow(
				'workspace_mcp_tokens masih berisi baris'
			);
			await client.query('ROLLBACK TO SAVEPOINT before_insert');
			await client.query(dropSql);

			const afterDrop = await client.query<{ table_name: string | null; fn_count: string }>(
				`SELECT
					to_regclass('public.workspace_mcp_tokens')::text AS table_name,
					(SELECT count(*)::text FROM pg_proc WHERE proname IN ('create_mcp_token', 'revoke_mcp_token', 'resolve_mcp_token')) AS fn_count`
			);
			expect(afterDrop.rows[0]).toEqual({ table_name: null, fn_count: '0' });
			await client.query('ROLLBACK');
		} finally {
			client.release();
		}

		expect(await a.run((db) => verifyAuditChain(db))).toMatchObject({ valid: true });
	});

	it('menjalankan kueri Koneksi dan Medsos kode baru pada DB sampai migrasi 0041 sebelum 0042 diterapkan lalu tetap lulus sesudah 0042', async () => {
		const seqDb = `nacel_seq_${randomBytes(4).toString('hex')}`;
		const migrationsDir = join(process.cwd(), 'migrations');
		const swapDb = (rawUrl: string) => {
			const parsed = new URL(rawUrl);
			parsed.pathname = `/${seqDb}`;
			return parsed.toString();
		};

		await database.admin.query(`CREATE DATABASE ${seqDb}`);
		const seqAdmin = new pg.Client({ connectionString: swapDb(database.urls.admin) });
		const seqMigrator = new pg.Client({ connectionString: swapDb(database.urls.migrator) });
		const seqApp = new pg.Pool({ connectionString: swapDb(database.urls.app), max: 2 });

		try {
			await seqAdmin.connect();
			await seqAdmin.query(await readFile(join(migrationsDir, '0000_roles.sql'), 'utf8'));

			await seqMigrator.connect();
			const firstPhase = await applyMigrations(seqMigrator, { to: '0041' });
			expect(firstPhase).toContain('0041_social_channel_monitoring.sql');
			expect(firstPhase).not.toContain('0042_drop_mcp_connectors.sql');
			expect(firstPhase).not.toContain('0043_medsos_browser_experiment.sql');

			const pendingCheck = await seqMigrator.query<{ name: string }>(
				`SELECT name FROM schema_migrations WHERE name IN ('0042_drop_mcp_connectors.sql', '0043_medsos_browser_experiment.sql')`
			);
			expect(pendingCheck.rows).toHaveLength(0);

			const mcpBeforeDrop = await seqMigrator.query<{ table_name: string | null }>(
				`SELECT to_regclass('public.workspace_mcp_tokens')::text AS table_name`
			);
			expect(mcpBeforeDrop.rows[0].table_name).toBe('workspace_mcp_tokens');

			const secondPhase = await applyMigrations(seqMigrator, { to: '0042' });
			expect(secondPhase).toEqual(['0042_drop_mcp_connectors.sql']);

			const mcpAfterDrop = await seqMigrator.query<{ table_name: string | null }>(
				`SELECT to_regclass('public.workspace_mcp_tokens')::text AS table_name`
			);
			expect(mcpAfterDrop.rows[0].table_name).toBeNull();

			const thirdPhase = await applyMigrations(seqMigrator);
			expect(thirdPhase).toContain('0043_medsos_browser_experiment.sql');
			expect(thirdPhase).toContain('0044_medsos_browser_worker.sql');
			expect(thirdPhase).toContain('0045_instagram_login_no_page.sql');
			expect(thirdPhase).toContain('0046_agent_thread_hide.sql');
			expect(thirdPhase).toContain('0047_medsos_companion.sql');

			const userRes = await seqAdmin.query<{ id: string }>(
				`INSERT INTO users (email) VALUES ($1) RETURNING id`,
				[`seq-${randomBytes(4).toString('hex')}@example.invalid`]
			);
			const userId = userRes.rows[0].id;
			const workspaceId = await createWorkspaceForUser(seqApp, userId, {
				name: 'Usaha Urutan',
				slug: `urutan-${randomBytes(4).toString('hex')}`
			});

			const afterMigrationsResult = await withWorkspace(
				seqApp,
				{ workspaceId, userId },
				async (db) => {
					const [overview, channels, posts, posters] = await Promise.all([
						listConnectionsOverview(db),
						listSocialChannels(db),
						listSocialPosts(db),
						listSelectablePosters(db)
					]);
					return { overview, channels, posts, posters };
				}
			);
			expect(afterMigrationsResult.overview.channels).toEqual([]);
			expect(afterMigrationsResult.channels).toEqual([]);
			expect(afterMigrationsResult.posts).toEqual([]);
			expect(afterMigrationsResult.posters).toEqual([]);
		} finally {
			await seqApp.end().catch(() => {});
			await seqMigrator.end().catch(() => {});
			await seqAdmin.end().catch(() => {});
			await database.admin.query(`DROP DATABASE IF EXISTS ${seqDb} WITH (FORCE)`).catch(() => {});
		}
	});

	it('menolak nilai --to yang tidak valid pada scripts/migrate.ts dengan kode keluar non-nol dan pesan pemakaian', () => {
		for (const badArgs of [
			['up', '--to', 'abc'],
			['up', '--to', '41'],
			['up', '--to', ''],
			['up', '--to']
		]) {
			const result = spawnSync('node', ['scripts/migrate.ts', ...badArgs], {
				cwd: process.cwd(),
				encoding: 'utf8'
			});
			expect(result.status).not.toBe(0);
			expect(result.stderr).toContain('Pemakaian: node scripts/migrate.ts roles|up [--to NNNN]');
		}
	});
});
