import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import pg from 'pg';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import {
	checkWorkspaceChannelHealth,
	completeSocialOAuthCallback,
	OAuthFlowError,
	startSocialOAuth
} from '../../src/lib/server/medsos/oauth.ts';
import { createSecretsKeyRing } from '../../src/lib/server/vault/crypto.ts';
import { putSecret } from '../../src/lib/server/vault/index.ts';
import { medsosOAuthSecretKind } from '../../src/lib/medsos/posts.ts';
import { applyMigrations } from '../../scripts/lib/migrations.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();
const env = {
	COMPOSIO_API_KEY: 'composio-uji',
	COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID: 'ac_ig',
	ZERNIO_API_KEY: 'zernio-uji'
};

type Tenant = Awaited<ReturnType<typeof setupTenant>>;
type Route = { status?: number; body: unknown; onCall?: () => Promise<void> };

async function setupTenant(label: string) {
	const created = await database.createTenant(label);
	return {
		...created,
		sessionId: crypto.randomUUID(),
		run: <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
			withWorkspace(database.app, created, work)
	};
}

function stubFetch(routes: Record<string, Route>) {
	const urls: string[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const method = (init?.method ?? 'GET').toUpperCase();
			urls.push(url);
			const key = Object.keys(routes).find((candidate) => {
				const [verb, ...rest] = candidate.split(' ');
				return verb === method && url.includes(rest.join(' '));
			});
			const hit: Route = key ? routes[key] : { status: 404, body: {} };
			await hit.onCall?.();
			return new Response(JSON.stringify(hit.body), { status: hit.status ?? 200 });
		})
	);
	return urls;
}

async function seedChannel(
	t: Tenant,
	platform: string,
	name: string,
	options: { status?: string; scopes?: string | null; accountId?: string | null } = {}
) {
	const { rows } = await database.admin.query<{ id: string }>(
		`INSERT INTO social_channels
		   (workspace_id, platform, display_name, handle, page_name, status, external_account_id, oauth_scopes)
		 VALUES ($1, $2, $3, $4, $3, $5, $6, $7) RETURNING id`,
		[
			t.workspaceId,
			platform,
			name,
			`@${name.toLowerCase().replace(/\W+/g, '')}`,
			options.status ?? 'aktif',
			options.accountId === undefined ? `acct-${name}` : options.accountId,
			options.scopes === undefined ? null : options.scopes
		]
	);
	return rows[0].id;
}

async function readChannel(id: string) {
	const { rows } = await database.admin.query<{
		status: string;
		note: string | null;
		version: number;
	}>('SELECT status, note, version FROM social_channels WHERE id = $1', [id]);
	return rows[0];
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('pemeriksaan kesehatan kanal terkelola', () => {
	it('menandai kanal yang akunnya mati dan membiarkan yang sehat, langsung, nonaktif, atau milik tenant lain', async () => {
		const a = await setupTenant('health-a');
		const b = await setupTenant('health-b');
		const ig = await seedChannel(a, 'instagram', 'IG Mati', { scopes: 'composio_managed' });
		const threads = await seedChannel(a, 'threads', 'Threads Sehat', {
			scopes: 'zernio_managed',
			accountId: 'z1'
		});
		const tiktok = await seedChannel(a, 'tiktok', 'TikTok Mati', {
			scopes: 'zernio_managed',
			accountId: 'z2'
		});
		const direct = await seedChannel(a, 'facebook', 'FB Langsung', { scopes: 'pages_show_list' });
		const off = await seedChannel(a, 'instagram', 'IG Nonaktif', {
			status: 'nonaktif',
			scopes: 'composio_managed'
		});
		const other = await seedChannel(b, 'instagram', 'IG Tenant Lain', {
			scopes: 'composio_managed'
		});
		const before = await readChannel(ig);

		const urls = stubFetch({
			'GET /connected_accounts?': { body: { items: [{ id: 'ca_1', status: 'EXPIRED' }] } },
			'GET /profiles?externalId=': {
				body: { profiles: [{ _id: 'p_a', externalId: a.workspaceId }] }
			},
			'GET /accounts/health?profileId=p_a': {
				body: {
					accounts: [
						{ accountId: 'z1', status: 'healthy', tokenValid: true },
						{ accountId: 'z2', status: 'error', needsReconnect: true }
					]
				}
			}
		});

		const result = await checkWorkspaceChannelHealth(a.run, env, a.workspaceId);

		expect(result).toEqual({ checked: 3, flagged: 2 });
		expect(await readChannel(ig)).toMatchObject({ status: 'perlu_sambung_ulang' });
		expect((await readChannel(ig)).note).toContain('Koneksi');
		expect((await readChannel(ig)).version).toBe(before.version + 1);
		expect((await readChannel(tiktok)).status).toBe('perlu_sambung_ulang');
		for (const id of [threads, direct]) expect((await readChannel(id)).status).toBe('aktif');
		expect((await readChannel(off)).status).toBe('nonaktif');
		expect((await readChannel(other)).status).toBe('aktif');
		expect(urls.some((url) => url.includes(b.workspaceId))).toBe(false);
	});

	it('tidak mengubah apa pun saat penyedia tidak bisa dihubungi', async () => {
		const t = await setupTenant('health-down');
		const ig = await seedChannel(t, 'instagram', 'IG Ragu', { scopes: 'composio_managed' });
		stubFetch({ 'GET /connected_accounts?': { status: 503, body: {} } });

		expect(await checkWorkspaceChannelHealth(t.run, env, t.workspaceId)).toEqual({
			checked: 1,
			flagged: 0
		});
		expect((await readChannel(ig)).status).toBe('aktif');
	});

	it('tidak menandai kanal yang baru disambung ulang saat pemeriksaan berjalan', async () => {
		const t = await setupTenant('health-race');
		const ig = await seedChannel(t, 'instagram', 'IG Balapan', { scopes: 'composio_managed' });
		stubFetch({
			'GET /connected_accounts?': {
				body: { items: [] },
				onCall: async () => {
					await database.admin.query(
						'UPDATE social_channels SET version = version + 1 WHERE id = $1',
						[ig]
					);
				}
			}
		});

		expect(await checkWorkspaceChannelHealth(t.run, env, t.workspaceId)).toEqual({
			checked: 1,
			flagged: 0
		});
		expect((await readChannel(ig)).status).toBe('aktif');
	});

	it('pekerja hanya melihat workspace yang punya kanal terkelola aktif, lewat fungsi gerbang', async () => {
		const withManaged = await setupTenant('gate-managed');
		const onlyBroken = await setupTenant('gate-broken');
		const onlyDirect = await setupTenant('gate-direct');
		await seedChannel(withManaged, 'instagram', 'IG Gerbang', { scopes: 'composio_managed' });
		await seedChannel(onlyBroken, 'instagram', 'IG Rusak', {
			status: 'perlu_sambung_ulang',
			scopes: 'composio_managed'
		});
		await seedChannel(onlyDirect, 'facebook', 'FB Gerbang', { scopes: 'pages_show_list' });

		const listed = await database.worker.query<{ workspace_id: string }>(
			'SELECT workspace_id FROM list_social_channel_health_workspaces()'
		);
		const ids = listed.rows.map((row) => row.workspace_id);
		expect(ids).toContain(withManaged.workspaceId);
		expect(ids).not.toContain(onlyBroken.workspaceId);
		expect(ids).not.toContain(onlyDirect.workspaceId);

		const direct = await database.worker.query('SELECT id FROM social_channels');
		expect(direct.rowCount).toBe(0);
		await expect(
			database.app.query('SELECT workspace_id FROM list_social_channel_health_workspaces()')
		).rejects.toThrow(/permission denied/);
	});

	it('kanal terkelola yang ditandai tidak bisa dipulihkan lewat ubah status manual', async () => {
		const t = await setupTenant('health-manual');
		const ig = await seedChannel(t, 'instagram', 'IG Manual', { scopes: 'composio_managed' });
		stubFetch({ 'GET /connected_accounts?': { body: { items: [] } } });
		await checkWorkspaceChannelHealth(t.run, env, t.workspaceId);
		const ring = createSecretsKeyRing({ key: randomBytes(32).toString('base64'), version: 1 });
		await t.run((db) =>
			putSecret(
				db,
				{
					workspaceId: t.workspaceId,
					kind: medsosOAuthSecretKind(ig),
					label: 'uji',
					plaintext: '{}'
				},
				ring
			)
		);

		const outcome = await t.run((db) =>
			submitProposal(
				db,
				{ workspaceId: t.workspaceId, actor: { type: 'user', id: t.userId } },
				{
					actionType: 'social_channel.set_status',
					params: { channelId: ig, status: 'aktif' },
					idempotencyKey: crypto.randomUUID(),
					mode: 'direct'
				}
			)
		);

		expect(outcome.kind).toBe('failed');
		if (outcome.kind === 'failed') {
			expect(outcome.proposal.error).toContain('disambung ulang lewat Koneksi');
		}
		expect((await readChannel(ig)).status).toBe('perlu_sambung_ulang');
	});
});

describe('callback sambungan terkelola', () => {
	const redirectUri = 'https://app.nacel.test/medsos/oauth/callback';
	const ring = createSecretsKeyRing({ key: randomBytes(32).toString('base64'), version: 1 });

	function zernioRoutes(workspaceId: string, accounts: unknown[]) {
		return {
			'GET /profiles?externalId=': {
				body: { profiles: [{ _id: `p_${workspaceId}`, externalId: workspaceId }] }
			},
			'GET /connect/threads': { body: { authUrl: 'https://zernio.test/otorisasi' } },
			'GET /accounts?profileId=': { body: { accounts } }
		};
	}

	async function connect(t: Tenant, accountId: string) {
		const started = await t.run((db) =>
			startSocialOAuth(
				db,
				{ workspaceId: t.workspaceId, userId: t.userId, sessionId: t.sessionId },
				{ platform: 'threads', redirectUri },
				{ env, keyRing: ring }
			)
		);
		return completeSocialOAuthCallback(
			t.run,
			{ workspaceId: t.workspaceId, userId: t.userId, sessionId: t.sessionId },
			{ state: started.state, via: 'zernio', accountId },
			{ env, keyRing: ring }
		);
	}

	it('menyambung ulang akun Zernio yang sama tidak ditolak sebagai kode ganda', async () => {
		const t = await setupTenant('reconnect');
		stubFetch(
			zernioRoutes(t.workspaceId, [
				{
					_id: 'z1',
					platform: 'threads',
					username: 'tokoku',
					isActive: true,
					profileId: `p_${t.workspaceId}`
				}
			])
		);

		const first = await connect(t, 'z1');
		const second = await connect(t, 'z1');

		expect(second.channelId).toBe(first.channelId);
		expect(second.status).toBe('aktif');
	});

	it('menolak accountId milik profil tenant lain', async () => {
		const owner = await setupTenant('callback-owner');
		const intruder = await setupTenant('callback-intruder');
		stubFetch(
			zernioRoutes(intruder.workspaceId, [
				{
					_id: 'z-owner',
					platform: 'threads',
					isActive: true,
					profileId: `p_${owner.workspaceId}`
				}
			])
		);

		const attempt = connect(intruder, 'z-owner');

		await expect(attempt).rejects.toBeInstanceOf(OAuthFlowError);
		await expect(attempt).rejects.toMatchObject({ code: 'akun_belum_aktif' });
		const count = await database.admin.query(
			'SELECT 1 FROM social_channels WHERE workspace_id = $1',
			[intruder.workspaceId]
		);
		expect(count.rowCount).toBe(0);
	});
});

describe('migrasi 0054 membereskan sisa kanal eksperimen', () => {
	const databaseName = `nacel_mig_${randomBytes(4).toString('hex')}`;
	const dbUrl = (url: string) => {
		const next = new URL(url);
		next.pathname = `/${databaseName}`;
		return next.toString();
	};

	afterAll(async () => {
		await database.admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
	});

	it('mengubah kanal nonaktif tanpa akun menjadi perlu sambung ulang dengan RLS tetap dipaksa', async () => {
		await database.admin.query(`CREATE DATABASE ${databaseName}`);
		const admin = new pg.Client({ connectionString: dbUrl(database.urls.admin) });
		const migrator = new pg.Client({ connectionString: dbUrl(database.urls.migrator) });
		await admin.connect();
		await migrator.connect();
		try {
			await admin.query(await readFile('migrations/0000_roles.sql', 'utf8'));
			await applyMigrations(migrator, { to: '0053' });

			const ws = await admin.query<{ id: string }>(
				"INSERT INTO workspaces (name, slug) VALUES ('Toko Mig', 'toko-mig-54') RETURNING id"
			);
			const insert = async (
				platform: string,
				handle: string,
				status: string,
				accountId: string | null
			) => {
				const { rows } = await admin.query<{ id: string }>(
					`INSERT INTO social_channels
					   (workspace_id, platform, display_name, handle, page_name, status, external_account_id)
					 VALUES ($1, $2, $3, $3, $3, $4, $5) RETURNING id`,
					[ws.rows[0].id, platform, handle, status, accountId]
				);
				return rows[0].id;
			};
			const leftover = await insert('instagram', 'screw.em', 'nonaktif', null);
			const withAccount = await insert('instagram', 'ig.punya.akun', 'nonaktif', 'ca_1');
			const active = await insert('threads', 'threads.aktif', 'aktif', null);

			await applyMigrations(migrator);

			const read = async (id: string) =>
				(
					await admin.query<{ status: string; note: string | null; version: number }>(
						'SELECT status, note, version FROM social_channels WHERE id = $1',
						[id]
					)
				).rows[0];
			expect(await read(leftover)).toMatchObject({ status: 'perlu_sambung_ulang', version: 2 });
			expect((await read(leftover)).note).toContain('Koneksi');
			expect(await read(withAccount)).toMatchObject({ status: 'nonaktif', version: 1 });
			expect(await read(active)).toMatchObject({ status: 'aktif', version: 1 });
			const rls = await admin.query<{ force: boolean }>(
				"SELECT relforcerowsecurity AS force FROM pg_class WHERE oid = 'social_channels'::regclass"
			);
			expect(rls.rows[0].force).toBe(true);
		} finally {
			await admin.end();
			await migrator.end();
		}
	}, 60_000);
});
