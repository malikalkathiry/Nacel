import { afterEach, describe, expect, it, vi } from 'vitest';
import { pullZernio } from './insights.ts';

const workspaceId = '11111111-1111-4111-8111-111111111111';
const channel = {
	id: '22222222-2222-4222-8222-222222222222',
	platform: 'threads',
	externalAccountId: 'z-th',
	externalPageId: null,
	oauthScopes: 'zernio_managed'
};
const targets = [
	{ postId: 'p1', externalId: 'th-1' },
	{ postId: 'p2', externalId: 'th-2' }
];

type Route = { status?: number; body?: unknown; fail?: boolean };

const analytics = (syncStatus: string, likes = 12) => ({
	platformAnalytics: [
		{ accountId: 'z-th', syncStatus, analytics: { likes, comments: 4, shares: 2, views: 900 } }
	]
});

const account = (followersCount?: number) => ({
	'GET /api/v1/profiles': { body: { profiles: [{ _id: 'p_own', externalId: workspaceId }] } },
	'GET /api/v1/accounts': {
		body: {
			accounts: [{ _id: 'z-th', ...(followersCount === undefined ? {} : { followersCount }) }]
		}
	}
});

function stubZernio(routes: Record<string, Route>) {
	vi.stubGlobal(
		'fetch',
		vi.fn((input: string | URL | Request) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const hit = Object.entries(routes).find(([key]) => url.includes(key.split(' ')[1]))?.[1];
			if (hit?.fail) return Promise.reject(new Error('timeout'));
			return Promise.resolve(
				new Response(JSON.stringify(hit?.body ?? {}), { status: hit ? (hit.status ?? 200) : 404 })
			);
		})
	);
}

const pull = () => pullZernio('kunci-uji', workspaceId, channel, targets);

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('penarik insight Zernio memberi alasan untuk tiap balasan', () => {
	it('200 yang sudah sinkron menyimpan angka posting dan pengikut', async () => {
		stubZernio({
			'GET postId=th-1': { status: 200, body: analytics('synced', 12) },
			'GET postId=th-2': { status: 200, body: analytics('synced', 3) },
			...account(1200)
		});
		const result = await pull();
		expect(result).toMatchObject({ status: 'tersedia', reason: null, followers: 1200 });
		expect(result.posts.map((post) => post.metrics.likes)).toEqual([12, 3]);
	});

	it('202 pending untuk semua posting menjadi menunggu sinkron, bukan hilang diam-diam', async () => {
		stubZernio({
			'GET postId=th-1': { status: 202, body: { syncStatus: 'pending' } },
			'GET postId=th-2': { status: 202, body: { syncStatus: 'pending' } },
			...account()
		});
		const result = await pull();
		expect(result).toMatchObject({ status: 'menunggu_sinkron', followers: null, posts: [] });
		expect(result.reason).toMatch(/Menunggu sinkron Zernio: 2 posting/);
	});

	it('200 dengan entri akun pending dihitung menunggu sinkron juga', async () => {
		stubZernio({
			'GET postId=th-1': { status: 200, body: analytics('pending', 0) },
			'GET postId=th-2': { status: 200, body: analytics('pending', 0) },
			...account()
		});
		expect(await pull()).toMatchObject({ status: 'menunggu_sinkron', posts: [] });
	});

	it('sebagian posting sinkron: tersedia dengan catatan sisanya masih menunggu', async () => {
		stubZernio({
			'GET postId=th-1': { status: 200, body: analytics('synced', 12) },
			'GET postId=th-2': { status: 202, body: { syncStatus: 'pending' } },
			...account()
		});
		const result = await pull();
		expect(result).toMatchObject({ status: 'tersedia', followers: null });
		expect(result.posts).toHaveLength(1);
		expect(result.reason).toBe('1 posting masih menunggu sinkron Zernio.');
	});

	it('402 menjadi butuh add-on Analytics dan berhenti memanggil', async () => {
		stubZernio({
			'GET postId=th-1': {
				status: 402,
				body: { error: 'Analytics add-on required', code: 'analytics_addon_required' }
			}
		});
		const result = await pull();
		expect(result).toMatchObject({ status: 'butuh_addon', posts: [] });
		expect(result.reason).toContain('add-on Analytics');
		expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
	});

	it('429 gagal dengan alasan pembatasan dan mempertahankan posting yang sudah terbaca', async () => {
		stubZernio({
			'GET postId=th-1': { status: 200, body: analytics('synced', 12) },
			'GET postId=th-2': { status: 429, body: { error: 'rate limit' } }
		});
		const result = await pull();
		expect(result).toMatchObject({ status: 'gagal' });
		expect(result.reason).toContain('membatasi');
		expect(result.posts).toHaveLength(1);
	});

	it.each([500, 503])('%i gagal dengan kode di alasan', async (code) => {
		stubZernio({ 'GET postId=th-1': { status: code, body: {} } });
		const result = await pull();
		expect(result).toMatchObject({ status: 'gagal', posts: [] });
		expect(result.reason).toContain(`kode ${code}`);
	});

	it('401 gagal dengan kode di alasan', async () => {
		stubZernio({ 'GET postId=th-1': { status: 401, body: {} } });
		expect(await pull()).toMatchObject({ status: 'gagal' });
	});

	it('kode lain (404) dan tanpa jawaban tercatat, tidak dilewati diam-diam', async () => {
		stubZernio({
			'GET postId=th-1': { status: 404, body: {} },
			'GET postId=th-2': { fail: true },
			...account()
		});
		const result = await pull();
		expect(result).toMatchObject({ status: 'gagal', posts: [] });
		expect(result.reason).toBe('2 posting tidak terbaca (404, tanpa jawaban).');
	});

	it('satu posting tak terbaca tidak membuang posting lain yang sinkron', async () => {
		stubZernio({
			'GET postId=th-1': { status: 200, body: analytics('synced', 7) },
			'GET postId=th-2': { fail: true },
			...account()
		});
		const result = await pull();
		expect(result).toMatchObject({ status: 'tersedia' });
		expect(result.posts).toHaveLength(1);
		expect(result.reason).toBe('1 posting tidak terbaca (tanpa jawaban).');
	});

	it('tanpa posting terbit dan tanpa pengikut tetap tidak tersedia dengan penjelasan', async () => {
		stubZernio({ ...account() });
		const result = await pullZernio('kunci-uji', workspaceId, channel, []);
		expect(result.status).toBe('tidak_tersedia');
		expect(result.reason).toContain('add-on Analytics');
	});
});
