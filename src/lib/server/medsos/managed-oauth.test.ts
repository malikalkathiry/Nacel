import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	checkManagedChannelHealth,
	completeComposioGmailOAuth,
	completeManagedSocialOAuth,
	startManagedSocialOAuth
} from './managed-oauth.ts';

const env = {
	COMPOSIO_API_KEY: 'kunci-uji',
	COMPOSIO_GMAIL_AUTH_CONFIG_ID: 'ac_gmail',
	COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID: 'ac_ig',
	ZERNIO_API_KEY: 'zernio-uji'
};
const workspaceId = '11111111-1111-4111-8111-111111111111';

type Route = { status?: number; body: unknown };
type Call = { url: string; method: string; body: Record<string, unknown> | null };

function stubFetch(routes: Record<string, Route>) {
	const calls: Call[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn((input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const method = (init?.method ?? 'GET').toUpperCase();
			calls.push({
				url,
				method,
				body: typeof init?.body === 'string' ? (JSON.parse(init.body) as Call['body']) : null
			});
			const key = Object.keys(routes).find((candidate) => {
				const [verb, ...rest] = candidate.split(' ');
				return verb === method && url.includes(rest.join(' '));
			});
			const hit: Route = key ? routes[key] : { status: 404, body: {} };
			return Promise.resolve(new Response(JSON.stringify(hit.body), { status: hit.status ?? 200 }));
		})
	);
	return calls;
}

const ownProfile = { _id: 'p_own', externalId: workspaceId, name: `Nacel ${workspaceId}` };
const profileLookup = { 'GET /profiles?externalId=': { body: { profiles: [ownProfile] } } };

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('sambungan Composio dan Zernio hanya sah untuk akun aktif milik workspace', () => {
	it('menolak callback tanpa akun dan tidak mengarang ID', async () => {
		stubFetch({ 'GET /connected_accounts?': { body: { items: [] } } });
		await expect(completeComposioGmailOAuth(env, { workspaceId })).rejects.toThrow(
			/belum tersambung/
		);
	});

	it('menolak akun di daftar yang belum ACTIVE', async () => {
		stubFetch({
			'GET /connected_accounts?': { body: { items: [{ id: 'ca_9', status: 'INITIATED' }] } }
		});
		await expect(completeComposioGmailOAuth(env, { workspaceId })).rejects.toThrow(
			/belum tersambung/
		);
	});

	it('menolak bila verifikasi di Composio gagal', async () => {
		stubFetch({ 'GET /connected_accounts/ca_1': { status: 404, body: {} } });
		await expect(
			completeComposioGmailOAuth(env, { workspaceId, connectedAccountId: 'ca_1' })
		).rejects.toThrow(/belum bisa diverifikasi/);
	});

	it('menolak akun yang belum ACTIVE', async () => {
		stubFetch({
			'GET /connected_accounts/ca_1': { body: { id: 'ca_1', status: 'INITIATED' } }
		});
		await expect(
			completeComposioGmailOAuth(env, { workspaceId, connectedAccountId: 'ca_1' })
		).rejects.toThrow(/belum aktif/);
	});

	it('menolak akun milik workspace lain', async () => {
		stubFetch({
			'GET /connected_accounts/ca_1': {
				body: { id: 'ca_1', status: 'ACTIVE', user_id: 'workspace-lain' }
			}
		});
		await expect(
			completeComposioGmailOAuth(env, { workspaceId, connectedAccountId: 'ca_1' })
		).rejects.toThrow(/bukan milik/);
	});

	it('membuktikan pemilik lewat daftar akun workspace saat Composio tidak lagi mengirim user_id', async () => {
		const byId = {
			'GET /connected_accounts/ca_1': { body: { id: 'ca_1', status: 'ACTIVE' } }
		};
		stubFetch({
			...byId,
			'GET /connected_accounts?': { body: { items: [{ id: 'ca_lain', status: 'ACTIVE' }] } }
		});
		await expect(
			completeComposioGmailOAuth(env, { workspaceId, connectedAccountId: 'ca_1' })
		).rejects.toThrow(/bukan milik/);

		stubFetch({ ...byId, 'GET /connected_accounts?': { status: 503, body: {} } });
		await expect(
			completeComposioGmailOAuth(env, { workspaceId, connectedAccountId: 'ca_1' })
		).rejects.toThrow(/belum bisa diverifikasi/);

		const calls = stubFetch({
			...byId,
			'GET /connected_accounts?': { body: { items: [{ id: 'ca_1', status: 'ACTIVE' }] } }
		});
		await expect(
			completeComposioGmailOAuth(env, { workspaceId, connectedAccountId: 'ca_1' })
		).resolves.toMatchObject({ connectedAccountId: 'ca_1' });
		const list = new URL(calls.find((call) => call.url.includes('connected_accounts?'))!.url);
		expect(list.searchParams.get('user_ids')).toBe(workspaceId);
		expect(list.searchParams.get('auth_config_ids')).toBe('ac_gmail');
	});

	it('menolak akun dari konfigurasi otorisasi lain', async () => {
		stubFetch({
			'GET /connected_accounts/ca_1': {
				body: { id: 'ca_1', status: 'ACTIVE', user_id: workspaceId, auth_config: { id: 'ac_ig' } }
			}
		});
		await expect(
			completeComposioGmailOAuth(env, { workspaceId, connectedAccountId: 'ca_1' })
		).rejects.toThrow(/tidak berasal dari sambungan yang benar/);
	});

	it('menerima akun ACTIVE milik workspace dan membaca email-nya', async () => {
		stubFetch({
			'GET /connected_accounts/ca_1': {
				body: {
					id: 'ca_1',
					status: 'ACTIVE',
					user_id: workspaceId,
					auth_config: { id: 'ac_gmail' },
					data: { email: 'toko@gmail.com' }
				}
			}
		});
		await expect(
			completeComposioGmailOAuth(env, { workspaceId, connectedAccountId: 'ca_1' })
		).resolves.toMatchObject({ connectedAccountId: 'ca_1', email: 'toko@gmail.com' });
	});

	it('kanal Instagram via Composio tidak dibuat dari akun karangan', async () => {
		stubFetch({ 'GET /connected_accounts?': { body: { items: [] } } });
		await expect(completeManagedSocialOAuth('instagram', env, { workspaceId })).rejects.toThrow(
			/belum tersambung/
		);
	});
});

describe('Zernio memakai satu profil per workspace', () => {
	const redirectUri = 'https://app.nacel.test/medsos/oauth/callback';
	const connectRoute = {
		'GET /connect/threads': { body: { authUrl: 'https://zernio.test/otorisasi' } }
	};

	it('membuat profil bernama workspace bila belum ada, lalu memulai sambungan dengannya', async () => {
		const calls = stubFetch({
			'GET /profiles?externalId=': { body: { profiles: [] } },
			'POST /profiles': { status: 201, body: { profile: { _id: 'p_baru' } } },
			...connectRoute
		});
		const url = await startManagedSocialOAuth('threads', env, {
			workspaceId,
			redirectUri,
			state: 's1'
		});
		expect(url).toBe('https://zernio.test/otorisasi');
		const created = calls.find((call) => call.method === 'POST');
		expect(created?.body).toEqual({ name: `Nacel ${workspaceId}`, externalId: workspaceId });
		const connect = new URL(calls.find((call) => call.url.includes('/connect/threads'))!.url);
		expect(connect.searchParams.get('profileId')).toBe('p_baru');
	});

	it('memakai ulang profil milik workspace tanpa membuat yang baru', async () => {
		const calls = stubFetch({ ...profileLookup, ...connectRoute });
		await startManagedSocialOAuth('threads', env, { workspaceId, redirectUri, state: 's1' });
		expect(calls.some((call) => call.method === 'POST')).toBe(false);
		const connect = new URL(calls.find((call) => call.url.includes('/connect/threads'))!.url);
		expect(connect.searchParams.get('profileId')).toBe('p_own');
	});

	it('tidak memakai profil lain walau Zernio mengembalikannya', async () => {
		const calls = stubFetch({
			'GET /profiles?externalId=': {
				body: { profiles: [{ _id: 'p_default', externalId: null, isDefault: true }] }
			},
			'POST /profiles': { status: 201, body: { profile: { _id: 'p_baru' } } },
			...connectRoute
		});
		await startManagedSocialOAuth('threads', env, { workspaceId, redirectUri, state: 's1' });
		const connect = new URL(calls.find((call) => call.url.includes('/connect/threads'))!.url);
		expect(connect.searchParams.get('profileId')).toBe('p_baru');
	});

	it('memakai profil yang baru dibuat permintaan lain saat terjadi benturan externalId', async () => {
		const calls = stubFetch({
			'GET /profiles?externalId=': { body: { profiles: [] } },
			'POST /profiles': {
				status: 409,
				body: {
					code: 'profile_external_id_conflict',
					details: { existingProfileId: 'p_balapan' }
				}
			},
			...connectRoute
		});
		await startManagedSocialOAuth('threads', env, { workspaceId, redirectUri, state: 's1' });
		const connect = new URL(calls.find((call) => call.url.includes('/connect/threads'))!.url);
		expect(connect.searchParams.get('profileId')).toBe('p_balapan');
	});

	it('tidak memakai profil dari benturan nama dan memberi pesan jelas bila paket Zernio menolak', async () => {
		stubFetch({
			'GET /profiles?externalId=': { body: { profiles: [] } },
			'POST /profiles': {
				status: 409,
				body: { code: 'profile_name_conflict', details: { existingProfileId: 'p_orang' } }
			}
		});
		await expect(
			startManagedSocialOAuth('threads', env, { workspaceId, redirectUri, state: 's1' })
		).rejects.toThrow(/Gagal membuat profil Zernio/);

		stubFetch({
			'GET /profiles?externalId=': { body: { profiles: [] } },
			'POST /profiles': { status: 402, body: { code: 'PAYMENT_REQUIRED' } }
		});
		await expect(
			startManagedSocialOAuth('threads', env, { workspaceId, redirectUri, state: 's1' })
		).rejects.toThrow(/Paket Zernio/);
	});

	it('menerima akun aktif di profil workspace dan memakai username-nya', async () => {
		stubFetch({
			...profileLookup,
			'GET /accounts?profileId=p_own': {
				body: {
					accounts: [
						{
							_id: 'a1',
							platform: 'threads',
							username: 'tokoku',
							isActive: true,
							profileId: 'p_own'
						}
					]
				}
			}
		});
		await expect(
			completeManagedSocialOAuth('threads', env, { workspaceId, accountId: 'a1' })
		).resolves.toMatchObject({
			externalAccountId: 'a1',
			handle: '@tokoku',
			oauthScopes: 'zernio_managed'
		});
	});

	it('menolak accountId yang tidak ada di profil workspace ini', async () => {
		stubFetch({
			...profileLookup,
			'GET /accounts?profileId=p_own': {
				body: {
					accounts: [{ _id: 'a1', platform: 'threads', isActive: true, profileId: 'p_own' }]
				}
			}
		});
		await expect(
			completeManagedSocialOAuth('threads', env, { workspaceId, accountId: 'milik-tenant-lain' })
		).rejects.toThrow(/bukan milik workspace ini/);
	});

	it('menolak akun yang profilnya bukan profil workspace walau muncul di daftar', async () => {
		stubFetch({
			...profileLookup,
			'GET /accounts?profileId=p_own': {
				body: {
					accounts: [
						{ _id: 'a9', platform: 'threads', isActive: true, profileId: 'p_tenant_lain' },
						{ _id: 'a8', platform: 'threads', isActive: true }
					]
				}
			}
		});
		for (const accountId of ['a9', 'a8']) {
			await expect(
				completeManagedSocialOAuth('threads', env, { workspaceId, accountId })
			).rejects.toThrow(/bukan milik workspace ini/);
		}
	});

	it('menolak platform yang salah dan akun tidak aktif', async () => {
		stubFetch({
			...profileLookup,
			'GET /accounts?profileId=p_own': {
				body: {
					accounts: [
						{ _id: 'a1', platform: 'threads', isActive: true, profileId: 'p_own' },
						{ _id: 'a2', platform: 'tiktok', isActive: false, profileId: 'p_own' }
					]
				}
			}
		});
		await expect(
			completeManagedSocialOAuth('tiktok', env, { workspaceId, accountId: 'a1' })
		).rejects.toThrow(/bukan milik workspace ini/);
		await expect(
			completeManagedSocialOAuth('tiktok', env, { workspaceId, accountId: 'a2' })
		).rejects.toThrow(/belum aktif/);
	});

	it('tanpa accountId hanya menerima satu akun yang cocok', async () => {
		const accounts = (list: unknown[]) => ({
			...profileLookup,
			'GET /accounts?profileId=p_own': { body: { accounts: list } }
		});
		const own = (id: string, platform = 'tiktok') => ({
			_id: id,
			platform,
			isActive: true,
			profileId: 'p_own'
		});

		stubFetch(accounts([own('a1', 'threads')]));
		await expect(completeManagedSocialOAuth('tiktok', env, { workspaceId })).rejects.toThrow(
			/belum tersambung di Zernio/
		);

		stubFetch(accounts([own('a1'), own('a2')]));
		await expect(completeManagedSocialOAuth('tiktok', env, { workspaceId })).rejects.toThrow(
			/lebih dari satu akun/
		);

		stubFetch(accounts([own('a1'), own('a2', 'threads')]));
		await expect(completeManagedSocialOAuth('tiktok', env, { workspaceId })).resolves.toMatchObject(
			{ externalAccountId: 'a1' }
		);
	});

	it('menolak bila workspace belum punya profil di Zernio', async () => {
		stubFetch({ 'GET /profiles?externalId=': { body: { profiles: [] } } });
		await expect(
			completeManagedSocialOAuth('threads', env, { workspaceId, accountId: 'a1' })
		).rejects.toThrow(/belum tersambung di Zernio/);
	});
});

describe('pemeriksaan kesehatan kanal terkelola', () => {
	const instagram = { id: 'ch_ig', platform: 'instagram' as const, externalAccountId: 'ca_1' };
	const threads = { id: 'ch_th', platform: 'threads' as const, externalAccountId: 'a1' };
	const tiktok = { id: 'ch_tt', platform: 'tiktok' as const, externalAccountId: 'a2' };

	it('Composio: aktif lolos, tidak aktif minta sambung ulang, galat penyedia tidak memutuskan apa-apa', async () => {
		stubFetch({
			'GET /connected_accounts?': { body: { items: [{ id: 'ca_old', status: 'EXPIRED' }] } }
		});
		let result = await checkManagedChannelHealth(env, workspaceId, [instagram]);
		expect(result.get('ch_ig')?.verdict).toBe('reconnect');

		stubFetch({
			'GET /connected_accounts?': {
				body: {
					items: [
						{ id: 'ca_old', status: 'EXPIRED' },
						{ id: 'ca_1', status: 'ACTIVE' }
					]
				}
			}
		});
		result = await checkManagedChannelHealth(env, workspaceId, [instagram]);
		expect(result.get('ch_ig')?.verdict).toBe('ok');

		stubFetch({ 'GET /connected_accounts?': { status: 503, body: {} } });
		result = await checkManagedChannelHealth(env, workspaceId, [instagram]);
		expect(result.get('ch_ig')?.verdict).toBe('unknown');

		stubFetch({ 'GET /connected_accounts?': { body: { message: 'bukan daftar' } } });
		result = await checkManagedChannelHealth(env, workspaceId, [instagram]);
		expect(result.get('ch_ig')?.verdict).toBe('unknown');

		vi.stubGlobal(
			'fetch',
			vi.fn(() => Promise.reject(new Error('jaringan putus')))
		);
		result = await checkManagedChannelHealth(env, workspaceId, [instagram]);
		expect(result.get('ch_ig')?.verdict).toBe('unknown');
	});

	it('Zernio: menandai akun yang perlu sambung ulang atau hilang dari profil', async () => {
		stubFetch({
			...profileLookup,
			'GET /accounts/health?profileId=p_own': {
				body: {
					accounts: [
						{ accountId: 'a1', platform: 'threads', status: 'error', canPost: false },
						{ accountId: 'a2', platform: 'tiktok', status: 'error', needsReconnect: true }
					]
				}
			}
		});
		const result = await checkManagedChannelHealth(env, workspaceId, [threads, tiktok]);
		expect(result.get('ch_th')?.verdict).toBe('ok');
		expect(result.get('ch_tt')?.verdict).toBe('reconnect');

		stubFetch({
			...profileLookup,
			'GET /accounts/health?profileId=p_own': { body: { accounts: [] } }
		});
		const missing = await checkManagedChannelHealth(env, workspaceId, [threads]);
		expect(missing.get('ch_th')?.verdict).toBe('reconnect');
	});

	it('Zernio: profil hilang berarti sambung ulang, galat penyedia tidak memutuskan apa-apa', async () => {
		stubFetch({ 'GET /profiles?externalId=': { body: { profiles: [] } } });
		const noProfile = await checkManagedChannelHealth(env, workspaceId, [threads]);
		expect(noProfile.get('ch_th')?.verdict).toBe('reconnect');

		stubFetch({ 'GET /profiles?externalId=': { status: 500, body: {} } });
		const down = await checkManagedChannelHealth(env, workspaceId, [threads]);
		expect(down.has('ch_th')).toBe(false);

		stubFetch({
			...profileLookup,
			'GET /accounts/health?profileId=p_own': { status: 502, body: {} }
		});
		const badGateway = await checkManagedChannelHealth(env, workspaceId, [threads]);
		expect(badGateway.has('ch_th')).toBe(false);
	});
});
