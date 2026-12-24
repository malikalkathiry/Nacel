import { afterEach, describe, expect, it, vi } from 'vitest';
import { runTool } from '../../src/lib/server/agent/tools.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { socialPostMetrics } from '../../src/lib/server/db/schema.ts';
import {
	mapFacebookPagePost,
	mapInstagramMedia,
	mapZernioPostAnalytics,
	pullWorkspaceInsights,
	readSocialEngagement
} from '../../src/lib/server/medsos/insights.ts';
import { POST as pullInsights } from '../../src/routes/api/medsos/pull-insights/+server.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();
const env = {
	COMPOSIO_API_KEY: 'composio-uji',
	COMPOSIO_INSTAGRAM_AUTH_CONFIG_ID: 'ac_ig',
	ZERNIO_API_KEY: 'zernio-uji'
};

type Tenant = Awaited<ReturnType<typeof setupTenant>>;
type Route = { status?: number; body: unknown };

async function setupTenant(label: string) {
	const created = await database.createTenant(label);
	return {
		...created,
		run: <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
			withWorkspace(database.app, created, work)
	};
}

function zernioPostAnalytics(accountId: string, likes: number, syncStatus = 'synced') {
	const analytics = { impressions: 900, reach: 610, likes, comments: 4, shares: 2, views: 0 };
	return {
		postId: '6650f0c2a1b2c3d4e5f60718',
		latePostId: '6650f0c2a1b2c3d4e5f60718',
		status: 'published',
		publishedAt: '2026-12-20T03:00:00.000Z',
		analytics: {
			...analytics,
			saves: 0,
			clicks: 0,
			engagementRate: 0.9,
			lastUpdated: '2026-12-23T10:00:00.000Z'
		},
		platformAnalytics: [
			{
				platform: 'threads',
				status: 'published',
				platformPostId: 'th-1',
				accountId,
				accountUsername: 'tokoku',
				analytics,
				syncStatus,
				platformPostUrl: 'https://www.threads.net/@tokoku/post/th-1',
				errorMessage: null,
				errorCode: null
			}
		],
		syncStatus,
		message: null
	};
}

function stubFetch(routes: Record<string, Route>) {
	vi.stubGlobal(
		'fetch',
		vi.fn((input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			const method = (init?.method ?? 'GET').toUpperCase();
			const key = Object.keys(routes).find((candidate) => {
				const [verb, ...rest] = candidate.split(' ');
				return verb === method && url.includes(rest.join(' '));
			});
			const hit: Route = key ? routes[key] : { status: 404, body: {} };
			return Promise.resolve(new Response(JSON.stringify(hit.body), { status: hit.status ?? 200 }));
		})
	);
}

function zernioRoutes(t: Tenant, accountId: string, likes: number): Record<string, Route> {
	return {
		'GET zernio.com/api/v1/analytics?postId=th-': { body: zernioPostAnalytics(accountId, likes) },
		'GET zernio.com/api/v1/profiles': {
			body: { profiles: [{ _id: `p_${t.workspaceId}`, externalId: t.workspaceId }] }
		},
		'GET zernio.com/api/v1/accounts': {
			body: {
				accounts: [
					{
						_id: accountId,
						platform: 'threads',
						followersCount: 1200,
						profileId: `p_${t.workspaceId}`
					}
				]
			}
		}
	};
}

async function seedChannel(
	t: Tenant,
	platform: string,
	scopes: string,
	accountId: string,
	monitor = true
) {
	const { rows } = await database.admin.query<{ id: string }>(
		`INSERT INTO social_channels
		   (workspace_id, platform, display_name, handle, page_name, status, external_account_id,
		    oauth_scopes, monitor_weekly_insights)
		 VALUES ($1, $2, $3, $3, $3, 'aktif', $4, $5, $6) RETURNING id`,
		[t.workspaceId, platform, `${platform}-${accountId}`, accountId, scopes, monitor]
	);
	return rows[0].id;
}

async function seedPublished(t: Tenant, channelId: string, externalId: string, title: string) {
	const { rows } = await database.admin.query<{ id: string }>(
		`INSERT INTO social_posts (workspace_id, title, caption, status)
		 VALUES ($1, $2, 'Caption uji', 'terbit') RETURNING id`,
		[t.workspaceId, title]
	);
	await database.admin.query(
		`INSERT INTO social_post_targets (workspace_id, post_id, channel_id, status, external_id, published_at)
		 VALUES ($1, $2, $3, 'terbit', $4, now() - interval '2 days')`,
		[t.workspaceId, rows[0].id, channelId, externalId]
	);
	return rows[0].id;
}

const dueWorkspaces = async () =>
	(
		await database.worker.query<{ workspace_id: string }>(
			'SELECT workspace_id FROM list_social_insight_workspaces()'
		)
	).rows.map((row) => row.workspace_id);

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('pemetaan respons insight', () => {
	it('memetakan analitik satu posting Zernio hanya untuk akun kanal itu', () => {
		expect(mapZernioPostAnalytics(zernioPostAnalytics('z-th', 12), 'z-th')).toEqual({
			likes: 12,
			comments: 4,
			shares: 2,
			views: 900,
			reach: 610
		});
		expect(mapZernioPostAnalytics(zernioPostAnalytics('z-lain', 12), 'z-th')).toBeNull();
		expect(mapZernioPostAnalytics(zernioPostAnalytics('z-th', 12, 'pending'), 'z-th')).toBeNull();
		expect(
			mapZernioPostAnalytics(zernioPostAnalytics('z-th', 0, 'unavailable'), 'z-th')
		).toBeNull();
		expect(
			mapZernioPostAnalytics(
				{
					platformAnalytics: [{ accountId: 'z-th', syncStatus: 'synced', analytics: { likes: 5 } }]
				},
				'z-th'
			)
		).toEqual({ likes: 5, comments: null, shares: null, views: null, reach: null });
		expect(mapZernioPostAnalytics({ error: 'Analytics add-on required' }, 'z-th')).toBeNull();
	});

	it('memetakan posting Facebook dan media Instagram tanpa mengarang angka yang tidak dikirim', () => {
		expect(
			mapFacebookPagePost({
				id: '111_222',
				reactions: { data: [], summary: { total_count: 7 } },
				comments: { data: [], summary: { total_count: 2 } }
			})
		).toEqual({ likes: 7, comments: 2, shares: null, views: null, reach: null });
		expect(
			mapInstagramMedia({
				successful: true,
				data: { id: 'ig-1', like_count: 40, comments_count: 3 }
			})
		).toEqual({ likes: 40, comments: 3, shares: null, views: null, reach: null });
		expect(mapInstagramMedia({ successful: true, data: {} }).likes).toBeNull();
	});
});

describe('tarik insight harian', () => {
	it('menyimpan snapshot idempoten, terisolasi per workspace, dan dibaca tool agen', async () => {
		const a = await setupTenant('insight-a');
		const b = await setupTenant('insight-b');
		const threads = await seedChannel(a, 'threads', 'zernio_managed', 'z-th');
		const instagram = await seedChannel(a, 'instagram', 'composio_managed', 'ig-acct');
		await seedPublished(a, threads, 'th-1', 'Promo Threads');
		const igPost = await seedPublished(a, instagram, 'ig-media-1', 'Promo Instagram');
		const bChannel = await seedChannel(b, 'threads', 'zernio_managed', 'z-th-b');
		const bPost = await seedPublished(b, bChannel, 'th-b', 'Promo B');

		expect(await dueWorkspaces()).toEqual(expect.arrayContaining([a.workspaceId, b.workspaceId]));

		const composio: Record<string, Route> = {
			'POST backend.composio.dev/api/v3/tools/execute/INSTAGRAM_GET_IG_MEDIA': {
				body: { successful: true, data: { id: 'ig-media-1', like_count: 40, comments_count: 3 } }
			}
		};
		stubFetch({ ...zernioRoutes(a, 'z-th', 12), ...composio });
		expect(await pullWorkspaceInsights(a.run, env, a.workspaceId)).toEqual({
			channels: 2,
			posts: 2
		});
		stubFetch({ ...zernioRoutes(a, 'z-th', 15), ...composio });
		await pullWorkspaceInsights(a.run, env, a.workspaceId);

		const stored = await database.admin.query<{
			post_id: string;
			likes: string;
			views: string | null;
		}>(
			'SELECT post_id, likes, views FROM social_post_metrics WHERE workspace_id = $1 ORDER BY likes',
			[a.workspaceId]
		);
		expect(stored.rows.map((row) => [Number(row.likes), row.views && Number(row.views)])).toEqual([
			[15, 900],
			[40, null]
		]);
		const channelRows = await database.admin.query<{ status: string; followers: string | null }>(
			'SELECT status, followers FROM social_channel_metrics WHERE workspace_id = $1 ORDER BY followers',
			[a.workspaceId]
		);
		expect(channelRows.rows).toEqual([
			{ status: 'tersedia', followers: '1200' },
			{ status: 'tersedia', followers: null }
		]);

		const due = await dueWorkspaces();
		expect(due).not.toContain(a.workspaceId);
		expect(due).toContain(b.workspaceId);
		await database.admin.query(
			"UPDATE social_channel_metrics SET status = 'gagal', reason = 'Uji' WHERE channel_id = $1",
			[threads]
		);
		expect(await dueWorkspaces()).not.toContain(a.workspaceId);
		await database.admin.query(
			"UPDATE social_channel_metrics SET fetched_at = now() - interval '4 hours' WHERE channel_id = $1",
			[threads]
		);
		expect(await dueWorkspaces()).toContain(a.workspaceId);

		expect(await b.run((db) => db.select().from(socialPostMetrics))).toEqual([]);
		await expect(
			a.run((db) =>
				db.insert(socialPostMetrics).values({
					workspaceId: b.workspaceId,
					postId: bPost,
					channelId: bChannel,
					metricDate: '2026-12-01',
					source: 'zernio'
				})
			)
		).rejects.toThrow();
		expect((await database.worker.query('SELECT 1 FROM social_post_metrics')).rowCount).toBe(0);
		const forced = await database.admin.query<{ relname: string; force: boolean }>(
			`SELECT relname, relforcerowsecurity AS force FROM pg_class
			 WHERE relname IN ('social_post_metrics', 'social_channel_metrics') ORDER BY relname`
		);
		expect(forced.rows.every((row) => row.force)).toBe(true);

		const week = await a.run((db) => readSocialEngagement(db, { days: 7, limit: 5 }));
		expect(week).toMatchObject({
			publishedPosts: 2,
			measuredPosts: 2,
			totals: { likes: 55, comments: 7, shares: 2, views: 900, reach: 610 }
		});
		expect(week.topPosts[0]).toMatchObject({ postId: igPost, likes: 40, comments: 3 });
		expect(week.channels.find((c) => c.channelId === threads)).toMatchObject({
			status: 'gagal',
			followers: 1200
		});

		const empty = await b.run((db) => readSocialEngagement(db, { days: 30, limit: 5 }));
		expect(empty).toMatchObject({ measuredPosts: 0, publishedPosts: 1, topPosts: [] });
		expect(empty.channels).toEqual([expect.objectContaining({ status: 'belum_ditarik' })]);

		const context = { workspaceId: a.workspaceId, runId: crypto.randomUUID() };
		const tool = await a.run((db) =>
			runTool(db, context, 'get_social_engagement', { days: 7, limit: 1 })
		);
		expect(tool).toMatchObject({
			ok: true,
			data: { totals: { likes: 55 }, topPosts: [{ postId: igPost }] }
		});
		expect(tool.ok && tool.note).toContain('Hanya 1');
		const crossTool = await b.run((db) =>
			runTool(db, { ...context, workspaceId: b.workspaceId }, 'get_social_engagement', {})
		);
		expect(crossTool).toMatchObject({ ok: true, data: { measuredPosts: 0, topPosts: [] } });
		expect(
			await a.run((db) => runTool(db, context, 'get_social_engagement', { days: 31 }))
		).toMatchObject({ ok: false });
	});

	it('mencatat butuh add-on saat analitik Zernio belum aktif dan melewati kanal yang tidak dipantau', async () => {
		const c = await setupTenant('insight-addon');
		const threads = await seedChannel(c, 'threads', 'zernio_managed', 'z-th-c');
		await seedChannel(c, 'tiktok', 'zernio_managed', 'z-tt-c', false);
		await seedPublished(c, threads, 'th-c', 'Promo C');
		stubFetch({
			'GET zernio.com/api/v1/analytics': {
				status: 402,
				body: { error: 'Analytics add-on required', code: 'analytics_addon_required' }
			}
		});

		expect(await pullWorkspaceInsights(c.run, env, c.workspaceId)).toEqual({
			channels: 1,
			posts: 0
		});

		const engagement = await c.run((db) => readSocialEngagement(db, { days: 7, limit: 5 }));
		expect(engagement.totals).toEqual({
			likes: null,
			comments: null,
			shares: null,
			views: null,
			reach: null
		});
		expect(engagement.channels).toHaveLength(1);
		expect(engagement.channels[0]).toMatchObject({ channelId: threads, status: 'butuh_addon' });
		expect(engagement.channels[0].reason).toContain('add-on');
		expect(await dueWorkspaces()).not.toContain(c.workspaceId);
		const tool = await c.run((db) =>
			runTool(
				db,
				{ workspaceId: c.workspaceId, runId: crypto.randomUUID() },
				'get_social_engagement',
				{}
			)
		);
		expect(tool.ok && tool.note).toContain('Jangan menebak');
	});

	it('mencatat menunggu sinkron saat Zernio menjawab 202 dan mencoba lagi setelah 3 jam', async () => {
		const e = await setupTenant('insight-pending');
		const threads = await seedChannel(e, 'threads', 'zernio_managed', 'z-th-e');
		await seedPublished(e, threads, 'th-e', 'Promo E');
		stubFetch({
			'GET zernio.com/api/v1/analytics': { status: 202, body: { syncStatus: 'pending' } }
		});

		expect(await pullWorkspaceInsights(e.run, env, e.workspaceId)).toEqual({
			channels: 1,
			posts: 0
		});

		const engagement = await e.run((db) => readSocialEngagement(db, { days: 7, limit: 5 }));
		expect(engagement.channels[0]).toMatchObject({
			channelId: threads,
			status: 'menunggu_sinkron'
		});
		expect(engagement.channels[0].reason).toContain('Menunggu sinkron Zernio');
		expect(await dueWorkspaces()).not.toContain(e.workspaceId);
		await database.admin.query(
			"UPDATE social_channel_metrics SET fetched_at = now() - interval '4 hours' WHERE channel_id = $1",
			[threads]
		);
		expect(await dueWorkspaces()).toContain(e.workspaceId);
	});

	it('menyimpan posting yang berhasil walau satu panggilan Zernio gagal di tengah jalan', async () => {
		const d = await setupTenant('insight-partial');
		const threads = await seedChannel(d, 'threads', 'zernio_managed', 'z-th-d');
		const good = await seedPublished(d, threads, 'th-1', 'Promo Baik');
		await seedPublished(d, threads, 'th-2', 'Promo Timeout');
		const routes = zernioRoutes(d, 'z-th-d', 9);
		vi.stubGlobal(
			'fetch',
			vi.fn((input: string | URL | Request) => {
				const url =
					typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
				if (url.includes('postId=th-2')) return Promise.reject(new Error('timeout'));
				const key = Object.keys(routes).find((candidate) => url.includes(candidate.slice(4)));
				return Promise.resolve(new Response(JSON.stringify(key ? routes[key].body : {})));
			})
		);

		expect(await pullWorkspaceInsights(d.run, env, d.workspaceId)).toEqual({
			channels: 1,
			posts: 1
		});

		const stored = await database.admin.query<{ post_id: string }>(
			'SELECT post_id FROM social_post_metrics WHERE workspace_id = $1',
			[d.workspaceId]
		);
		expect(stored.rows.map((row) => row.post_id)).toEqual([good]);
		const channel = await database.admin.query<{ status: string }>(
			'SELECT status FROM social_channel_metrics WHERE channel_id = $1',
			[threads]
		);
		expect(channel.rows).toEqual([{ status: 'tersedia' }]);
	});

	it('endpoint tarik insight menolak permintaan tanpa kunci mesin', async () => {
		const res = await pullInsights({
			request: new Request('https://app.nacel.test/api/medsos/pull-insights', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ workspaceId: crypto.randomUUID() })
			})
		} as never);
		expect(res.status).toBe(401);
	});
});
