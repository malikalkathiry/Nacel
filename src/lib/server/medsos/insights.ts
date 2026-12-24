import { and, desc, eq, gte, inArray, isNotNull, sql } from 'drizzle-orm';
import type { SocialPlatform } from '../../medsos/posts.js';
import type { Database } from '../db/context.js';
import {
	socialChannelMetrics,
	socialChannels,
	socialPostMetrics,
	socialPostTargets
} from '../db/schema.js';
import {
	executeComposioTool,
	findZernioProfileId,
	idOf,
	managedOAuthScopes,
	recordsOf,
	type ManagedOAuthEnv
} from './managed-oauth.js';

export const insightWindowDays = 30;
const maxTargetsPerRun = 30;
const reasonLimit = 300;
const zernioBase = 'https://zernio.com/api/v1';

export type PostMetrics = {
	likes: number | null;
	comments: number | null;
	shares: number | null;
	views: number | null;
	reach: number | null;
};

export type InsightStatus =
	'tersedia' | 'menunggu_sinkron' | 'butuh_addon' | 'tidak_tersedia' | 'gagal';
type InsightSource = 'zernio' | 'composio';
type ChannelPull = {
	status: InsightStatus;
	reason: string | null;
	followers: number | null;
	posts: Array<{ postId: string; metrics: PostMetrics }>;
};
type Target = { postId: string; externalId: string };
type Channel = {
	id: string;
	platform: string;
	externalAccountId: string | null;
	externalPageId: string | null;
	oauthScopes: string | null;
};

const record = (value: unknown): Record<string, unknown> =>
	value && typeof value === 'object' && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};

const count = (value: unknown) =>
	typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null;

const clipReason = (value: string) => value.trim().slice(0, reasonLimit) || 'Tanpa keterangan';

const unavailable = (reason: string): ChannelPull => ({
	status: 'tidak_tersedia',
	reason,
	followers: null,
	posts: []
});

const failed = (reason: string, posts: ChannelPull['posts'] = []): ChannelPull => ({
	status: 'gagal',
	reason: clipReason(reason),
	followers: null,
	posts
});

const hasAnyMetric = (metrics: PostMetrics) => Object.values(metrics).some((v) => v !== null);

export function mapZernioPostAnalytics(body: unknown, accountId: string): PostMetrics | null {
	const entry = recordsOf(record(body).platformAnalytics).find(
		(item) => item.accountId === accountId
	);
	if (!entry || entry.syncStatus !== 'synced') return null;
	const analytics = record(entry.analytics ?? record(body).analytics);
	const views = count(analytics.views);
	const metrics = {
		likes: count(analytics.likes),
		comments: count(analytics.comments),
		shares: count(analytics.shares),
		views: views || (count(analytics.impressions) ?? views),
		reach: count(analytics.reach)
	};
	return hasAnyMetric(metrics) ? metrics : null;
}

async function zernioGet(apiKey: string, path: string) {
	const res = await fetch(`${zernioBase}${path}`, {
		headers: { Authorization: `Bearer ${apiKey}` },
		signal: AbortSignal.timeout(15_000)
	});
	const body: unknown = await res.json().catch(() => null);
	return { status: res.status, body };
}

async function zernioFollowers(apiKey: string, workspaceId: string, accountId: string) {
	const profileId = await findZernioProfileId(apiKey, workspaceId);
	if (!profileId) return null;
	const { status, body } = await zernioGet(
		apiKey,
		`/accounts?profileId=${encodeURIComponent(profileId)}`
	);
	if (status !== 200) return null;
	const account = recordsOf(record(body).accounts).find((item) => idOf(item) === accountId);
	return count(account?.followersCount);
}

const zernioSyncPending = (body: unknown, accountId: string) =>
	recordsOf(record(body).platformAnalytics).find((item) => item.accountId === accountId)
		?.syncStatus === 'pending';

export async function pullZernio(
	apiKey: string,
	workspaceId: string,
	channel: Channel,
	targets: Target[]
): Promise<ChannelPull> {
	const accountId = channel.externalAccountId;
	if (!accountId)
		return unavailable('Kanal belum punya ID akun Zernio; sambungkan ulang lewat Koneksi.');
	const posts: ChannelPull['posts'] = [];
	let pending = 0;
	const unread: Array<number | string> = [];
	for (const target of targets) {
		const { status, body } = await zernioGet(
			apiKey,
			`/analytics?postId=${encodeURIComponent(target.externalId)}`
		).catch(() => ({ status: 0, body: null }));
		if (status === 402) {
			return {
				status: 'butuh_addon',
				reason: 'Paket Zernio butuh add-on Analytics untuk membaca angka posting.',
				followers: null,
				posts: []
			};
		}
		if (status === 429)
			return failed('Zernio sedang membatasi permintaan; dicoba lagi nanti.', posts);
		if (status === 401 || status === 403 || status >= 500) {
			return failed(`Zernio menjawab kode ${status} saat membaca analitik.`, posts);
		}
		if (status === 202 || (status === 200 && zernioSyncPending(body, accountId))) {
			pending++;
			continue;
		}
		if (status !== 200) {
			unread.push(status || 'tanpa jawaban');
			continue;
		}
		const metrics = mapZernioPostAnalytics(body, accountId);
		if (metrics) posts.push({ postId: target.postId, metrics });
	}
	const followers = await zernioFollowers(apiKey, workspaceId, accountId).catch(() => null);
	const notes: string[] = [];
	if (pending) notes.push(`${pending} posting masih menunggu sinkron Zernio`);
	if (unread.length) {
		notes.push(`${unread.length} posting tidak terbaca (${[...new Set(unread)].join(', ')})`);
	}
	if (posts.length > 0 || followers !== null) {
		return {
			status: 'tersedia',
			reason: notes.length ? `${notes.join('; ')}.` : null,
			followers,
			posts
		};
	}
	if (pending > 0) {
		return {
			status: 'menunggu_sinkron',
			reason: `Menunggu sinkron Zernio: ${pending} posting belum punya angka; dicoba lagi dalam beberapa jam.`,
			followers: null,
			posts: []
		};
	}
	if (unread.length > 0) return failed(`${notes.join('; ')}.`);
	return unavailable(
		'Zernio belum mengirim angka untuk kanal ini. Jumlah pengikut butuh add-on Analytics; angka posting muncul setelah Zernio menyinkronkan.'
	);
}

function dig(value: unknown, key: string, depth = 0): unknown {
	if (depth > 3) return undefined;
	const rec = record(value);
	if (key in rec) return rec[key];
	for (const nested of Object.values(rec)) {
		const found = dig(nested, key, depth + 1);
		if (found !== undefined) return found;
	}
	return undefined;
}

function postList(value: unknown, depth = 0): Array<Record<string, unknown>> {
	if (Array.isArray(value)) return recordsOf(value);
	return depth > 3 ? [] : postList(record(value).data, depth + 1);
}

const summaryCount = (value: unknown) => count(record(record(value).summary).total_count);

export function mapFacebookPagePost(post: Record<string, unknown>): PostMetrics {
	return {
		likes: summaryCount(post.reactions),
		comments: summaryCount(post.comments),
		shares: count(record(post.shares).count),
		views: null,
		reach: null
	};
}

export function mapInstagramMedia(data: unknown): PostMetrics {
	return {
		likes: count(dig(data, 'like_count')),
		comments: count(dig(data, 'comments_count')),
		shares: null,
		views: null,
		reach: null
	};
}

async function pullComposio(
	apiKey: string,
	workspaceId: string,
	channel: Channel,
	targets: Target[]
): Promise<ChannelPull> {
	const platform = channel.platform as SocialPlatform;
	const accountId = channel.externalPageId ?? channel.externalAccountId;
	if (platform !== 'instagram' && platform !== 'facebook') {
		return unavailable('Insight platform ini belum tersedia lewat Composio.');
	}
	if (!accountId)
		return unavailable('Kanal belum punya ID akun/halaman; sambungkan ulang lewat Koneksi.');
	if (targets.length === 0) {
		return unavailable(`Belum ada posting terbit ${insightWindowDays} hari terakhir untuk diukur.`);
	}
	const posts: ChannelPull['posts'] = [];
	let lastError: string | null = null;
	if (platform === 'instagram') {
		for (const target of targets) {
			const res = await executeComposioTool(apiKey, {
				slug: 'INSTAGRAM_GET_IG_MEDIA',
				userId: workspaceId,
				arguments: { ig_media_id: target.externalId, fields: 'id,like_count,comments_count' }
			}).catch((err: unknown) => ({
				ok: false,
				status: 0,
				data: {},
				error: err instanceof Error ? err.message : 'Composio tidak menjawab'
			}));
			if (!res.ok) {
				lastError = res.error ?? `Composio menjawab kode ${res.status}`;
				continue;
			}
			const metrics = mapInstagramMedia(res.data);
			if (hasAnyMetric(metrics)) posts.push({ postId: target.postId, metrics });
		}
	} else {
		const since = Math.floor(Date.now() / 1000) - insightWindowDays * 86_400;
		const res = await executeComposioTool(apiKey, {
			slug: 'FACEBOOK_GET_PAGE_POSTS',
			userId: workspaceId,
			arguments: {
				page_id: accountId,
				since,
				limit: 100,
				fields: 'id,reactions.summary(true),comments.summary(true),shares'
			}
		});
		if (!res.ok) return failed(res.error ?? `Composio menjawab kode ${res.status}`);
		const byId = new Map(postList(res.data).map((post) => [idOf(post.id), post]));
		for (const target of targets) {
			const post = byId.get(target.externalId);
			const metrics = post && mapFacebookPagePost(post);
			if (metrics && hasAnyMetric(metrics)) posts.push({ postId: target.postId, metrics });
		}
	}
	if (posts.length > 0) return { status: 'tersedia', reason: null, followers: null, posts };
	return lastError
		? failed(lastError)
		: unavailable('Composio belum mengembalikan angka untuk posting di kanal ini.');
}

function pullChannel(
	env: ManagedOAuthEnv,
	workspaceId: string,
	channel: Channel,
	targets: Target[],
	source: InsightSource
) {
	const key = (source === 'zernio' ? env.ZERNIO_API_KEY : env.COMPOSIO_API_KEY)?.trim();
	if (!key) {
		return Promise.resolve(
			unavailable(`${source === 'zernio' ? 'ZERNIO' : 'COMPOSIO'}_API_KEY belum dikonfigurasi.`)
		);
	}
	return source === 'zernio'
		? pullZernio(key, workspaceId, channel, targets)
		: pullComposio(key, workspaceId, channel, targets);
}

async function savePull(
	db: Database,
	workspaceId: string,
	channelId: string,
	source: InsightSource,
	pulled: ChannelPull
) {
	for (const { postId, metrics } of pulled.posts) {
		await db
			.insert(socialPostMetrics)
			.values({
				workspaceId,
				postId,
				channelId,
				metricDate: sql`workspace_today()`,
				source,
				...metrics
			})
			.onConflictDoUpdate({
				target: [
					socialPostMetrics.workspaceId,
					socialPostMetrics.postId,
					socialPostMetrics.channelId,
					socialPostMetrics.metricDate
				],
				set: { ...metrics, source, fetchedAt: sql`now()` }
			});
	}
	const values = {
		status: pulled.status,
		reason: pulled.reason ? clipReason(pulled.reason) : null,
		followers: pulled.followers,
		source
	};
	await db
		.insert(socialChannelMetrics)
		.values({ workspaceId, channelId, metricDate: sql`workspace_today()`, ...values })
		.onConflictDoUpdate({
			target: [
				socialChannelMetrics.workspaceId,
				socialChannelMetrics.channelId,
				socialChannelMetrics.metricDate
			],
			set: { ...values, fetchedAt: sql`now()` }
		});
}

export async function pullWorkspaceInsights(
	runWorkspace: <T>(work: (db: Database) => Promise<T>) => Promise<T>,
	env: ManagedOAuthEnv,
	workspaceId: string
): Promise<{ channels: number; posts: number }> {
	const channels = await runWorkspace((db) =>
		db
			.select({
				id: socialChannels.id,
				platform: socialChannels.platform,
				externalAccountId: socialChannels.externalAccountId,
				externalPageId: socialChannels.externalPageId,
				oauthScopes: socialChannels.oauthScopes
			})
			.from(socialChannels)
			.where(
				and(
					eq(socialChannels.workspaceId, workspaceId),
					eq(socialChannels.status, 'aktif'),
					eq(socialChannels.monitorWeeklyInsights, true),
					inArray(socialChannels.oauthScopes, managedOAuthScopes)
				)
			)
	);
	if (channels.length === 0) return { channels: 0, posts: 0 };

	const targets = await runWorkspace((db) =>
		db
			.select({
				postId: socialPostTargets.postId,
				channelId: socialPostTargets.channelId,
				externalId: socialPostTargets.externalId
			})
			.from(socialPostTargets)
			.where(
				and(
					eq(socialPostTargets.workspaceId, workspaceId),
					inArray(
						socialPostTargets.channelId,
						channels.map((channel) => channel.id)
					),
					eq(socialPostTargets.status, 'terbit'),
					isNotNull(socialPostTargets.externalId),
					gte(
						socialPostTargets.publishedAt,
						sql`now() - make_interval(days => ${insightWindowDays})`
					)
				)
			)
			.orderBy(desc(socialPostTargets.publishedAt))
			.limit(maxTargetsPerRun)
	);

	let posts = 0;
	for (const channel of channels) {
		const own = targets
			.filter((target) => target.channelId === channel.id)
			.map((target) => ({ postId: target.postId, externalId: target.externalId! }));
		const source: InsightSource = channel.oauthScopes === 'zernio_managed' ? 'zernio' : 'composio';
		const pulled = await pullChannel(env, workspaceId, channel, own, source).catch((err: unknown) =>
			failed(err instanceof Error ? err.message : 'Gagal menarik insight.')
		);
		await runWorkspace((db) => savePull(db, workspaceId, channel.id, source, pulled));
		posts += pulled.posts.length;
	}
	return { channels: channels.length, posts };
}

export type EngagementTotals = PostMetrics;

export type EngagementPost = PostMetrics & {
	postId: string;
	channelId: string;
	title: string;
	channelName: string;
	platform: SocialPlatform;
	publishedAt: Date | null;
	fetchedAt: Date;
};

export type EngagementChannelStatus = InsightStatus | 'belum_ditarik';

export type EngagementChannel = {
	channelId: string;
	displayName: string;
	platform: SocialPlatform;
	monitored: boolean;
	status: EngagementChannelStatus;
	reason: string | null;
	followers: number | null;
	followersChange: number | null;
	lastPulledAt: Date | null;
};

export type SocialEngagement = {
	days: number;
	publishedPosts: number;
	measuredPosts: number;
	totals: EngagementTotals;
	topPosts: EngagementPost[];
	channels: EngagementChannel[];
};

const metricKeys = ['likes', 'comments', 'shares', 'views', 'reach'] as const;
const toNumber = (value: string | number | null) => (value === null ? null : Number(value));
const interactions = (post: PostMetrics) =>
	(post.likes ?? 0) + (post.comments ?? 0) + (post.shares ?? 0);

export async function readSocialEngagement(
	db: Database,
	input: { days: number; channelId?: string; limit: number }
): Promise<SocialEngagement> {
	const onlyTarget = input.channelId ? sql`AND t.channel_id = ${input.channelId}` : sql``;
	const onlyChannel = input.channelId ? sql`AND c.id = ${input.channelId}` : sql``;
	const since = sql`now() - make_interval(days => ${input.days}::int)`;

	const latest = await db.execute<{
		post_id: string;
		channel_id: string;
		title: string;
		display_name: string;
		platform: SocialPlatform;
		published_at: Date | null;
		fetched_at: Date;
		likes: string | null;
		comments: string | null;
		shares: string | null;
		views: string | null;
		reach: string | null;
	}>(sql`
		SELECT DISTINCT ON (m.post_id, m.channel_id)
			m.post_id, m.channel_id, p.title, c.display_name, c.platform, t.published_at, m.fetched_at,
			m.likes, m.comments, m.shares, m.views, m.reach
		FROM social_post_metrics m
		JOIN social_post_targets t
			ON t.workspace_id = m.workspace_id AND t.post_id = m.post_id AND t.channel_id = m.channel_id
		JOIN social_posts p ON p.workspace_id = m.workspace_id AND p.id = m.post_id
		JOIN social_channels c ON c.workspace_id = m.workspace_id AND c.id = m.channel_id
		WHERE t.published_at >= ${since} ${onlyTarget}
		ORDER BY m.post_id, m.channel_id, m.metric_date DESC
	`);

	const published = await db.execute<{ total: string }>(sql`
		SELECT count(*) AS total FROM social_post_targets t
		WHERE t.status = 'terbit' AND t.published_at >= ${since} ${onlyTarget}
	`);

	const channelRows = await db.execute<{
		id: string;
		display_name: string;
		platform: SocialPlatform;
		monitored: boolean;
		status: InsightStatus | null;
		reason: string | null;
		fetched_at: Date | null;
		followers: string | null;
		followers_date: string | null;
		first_followers: string | null;
		first_date: string | null;
	}>(sql`
		SELECT c.id, c.display_name, c.platform, c.monitor_weekly_insights AS monitored,
			last.status, last.reason, last.fetched_at,
			fol.followers, fol.metric_date::text AS followers_date,
			first.followers AS first_followers, first.metric_date::text AS first_date
		FROM social_channels c
		LEFT JOIN LATERAL (
			SELECT m.status, m.reason, m.fetched_at FROM social_channel_metrics m
			WHERE m.workspace_id = c.workspace_id AND m.channel_id = c.id
			ORDER BY m.metric_date DESC LIMIT 1
		) last ON true
		LEFT JOIN LATERAL (
			SELECT m.followers, m.metric_date FROM social_channel_metrics m
			WHERE m.workspace_id = c.workspace_id AND m.channel_id = c.id AND m.followers IS NOT NULL
			ORDER BY m.metric_date DESC LIMIT 1
		) fol ON true
		LEFT JOIN LATERAL (
			SELECT m.followers, m.metric_date FROM social_channel_metrics m
			WHERE m.workspace_id = c.workspace_id AND m.channel_id = c.id AND m.followers IS NOT NULL
				AND m.metric_date >= workspace_today() - ${input.days}::int
			ORDER BY m.metric_date ASC LIMIT 1
		) first ON true
		WHERE (c.monitor_weekly_insights OR last.status IS NOT NULL) ${onlyChannel}
		ORDER BY c.display_name, c.id
	`);

	const posts: EngagementPost[] = latest.rows.map((row) => ({
		postId: row.post_id,
		channelId: row.channel_id,
		title: row.title,
		channelName: row.display_name,
		platform: row.platform,
		publishedAt: row.published_at,
		fetchedAt: row.fetched_at,
		likes: toNumber(row.likes),
		comments: toNumber(row.comments),
		shares: toNumber(row.shares),
		views: toNumber(row.views),
		reach: toNumber(row.reach)
	}));

	const totals = Object.fromEntries(
		metricKeys.map((key) => {
			const reported = posts.filter((post) => post[key] !== null);
			return [key, reported.length ? reported.reduce((sum, post) => sum + post[key]!, 0) : null];
		})
	) as EngagementTotals;

	return {
		days: input.days,
		publishedPosts: Number(published.rows[0]?.total ?? 0),
		measuredPosts: posts.length,
		totals,
		topPosts: posts
			.sort((a, b) => interactions(b) - interactions(a) || (b.views ?? 0) - (a.views ?? 0))
			.slice(0, input.limit),
		channels: channelRows.rows.map((row) => ({
			channelId: row.id,
			displayName: row.display_name,
			platform: row.platform,
			monitored: row.monitored,
			status: row.status ?? 'belum_ditarik',
			reason: row.reason,
			followers: toNumber(row.followers),
			followersChange:
				row.followers !== null &&
				row.first_followers !== null &&
				row.first_date !== row.followers_date
					? Number(row.followers) - Number(row.first_followers)
					: null,
			lastPulledAt: row.fetched_at
		}))
	};
}
