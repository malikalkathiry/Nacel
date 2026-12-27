import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type pg from 'pg';
import { z } from 'zod';
import {
	platformRuleError,
	socialPlatformLabels,
	type SocialPlatform,
	type SocialPostStatus
} from '../../medsos/posts.js';
import { config } from '../config.js';
import { withWorkspaceAsSystem, type Database } from '../db/context.js';
import { posters, socialChannels, socialPosts, socialPostTargets } from '../db/schema.js';
import { ActionError } from '../gateway/types.js';
import type { SecretsKeyRing } from '../vault/crypto.js';
import { jpegVariantUrl } from './jpeg.js';
import { executeComposioTool } from './managed-oauth.js';

const uuidSchema = z.uuid();

function hmacDigest(payload: string, key: Buffer): string {
	return createHmac('sha256', key).update(payload).digest('base64url');
}

export function signMediaToken(
	workspaceId: string,
	fileId: string,
	keyRing: SecretsKeyRing = config.secretsKeyRing
): string {
	const key = keyRing.keys.get(keyRing.activeVersion);
	if (!key) throw new Error('Kunci penandatanganan media tidak tersedia');
	const payload = `${workspaceId}:${fileId}`;
	return `${workspaceId}.${fileId}.${hmacDigest(payload, key)}`;
}

export function verifyMediaToken(
	token: string,
	keyRing: SecretsKeyRing = config.secretsKeyRing
): { workspaceId: string; fileId: string } | null {
	const parts = token.split('.');
	if (parts.length !== 3) return null;
	const [workspaceId, fileId, sig] = parts;
	if (!uuidSchema.safeParse(workspaceId).success || !uuidSchema.safeParse(fileId).success) {
		return null;
	}
	const payload = `${workspaceId}:${fileId}`;
	const sigBuf = Buffer.from(sig, 'utf8');
	for (const key of keyRing.keys.values()) {
		const expected = Buffer.from(hmacDigest(payload, key), 'utf8');
		if (expected.length === sigBuf.length && timingSafeEqual(expected, sigBuf)) {
			return { workspaceId, fileId };
		}
	}
	return null;
}

export type PublishRunner = <T>(work: (db: Database) => Promise<T>) => Promise<T>;

export type PublishInput = {
	workspaceId: string;
	postId: string;
	imageUrl?: string;
	publicOrigin?: string;
};

export type PublishTargetResult = {
	channelId: string;
	platform: SocialPlatform;
	status: 'terbit' | 'gagal';
	externalId: string | null;
	providerPostId: string | null;
	error: string | null;
};

export type PublishOutcome = {
	previousStatus: SocialPostStatus;
	previousVersion: number;
	nextVersion: number;
	status: SocialPostStatus;
	message: string | null;
	results: PublishTargetResult[];
};

const publishableStatuses = ['draf', 'terjadwal', 'gagal'];
const retryableTargetStatuses = ['menunggu', 'gagal'];
const errorLimit = 280;
const zernioPublishTimeoutMs = 40_000;
const uncertainMessage =
	'Tidak diketahui apakah sudah terbit; periksa di platform sebelum mencoba lagi';

function errorText(error: unknown) {
	const message = error instanceof Error ? error.message : 'Galat tidak dikenal';
	return message.slice(0, errorLimit);
}

function findId(value: unknown, keys: readonly string[], depth = 0): string | null {
	if (depth > 4 || value === null || value === undefined) return null;
	if (typeof value === 'string') {
		try {
			return findId(JSON.parse(value), keys, depth + 1);
		} catch {
			return null;
		}
	}
	if (typeof value !== 'object') return null;
	const record = value as Record<string, unknown>;
	for (const key of keys) {
		const found = record[key];
		if (typeof found === 'string' && found.trim()) return found.trim();
		if (typeof found === 'number') return String(found);
	}
	for (const nested of Object.values(record)) {
		const found = findId(nested, keys, depth + 1);
		if (found) return found;
	}
	return null;
}

const payload = (data: Record<string, unknown>) => data.data ?? data;

type Channel = typeof socialChannels.$inferSelect;
type PublishPlan = { channel: Channel; accountId: string };
type PublishContext = {
	workspaceId: string;
	caption: string;
	imageUrl: string | undefined;
	composioKey: string | undefined;
	zernioKey: string | undefined;
};

async function publishToFacebook(plan: PublishPlan, context: PublishContext) {
	const { channel, accountId } = plan;
	const res = await executeComposioTool(context.composioKey!, {
		slug: context.imageUrl ? 'FACEBOOK_CREATE_PHOTO_POST' : 'FACEBOOK_CREATE_POST',
		userId: context.workspaceId,
		arguments: context.imageUrl
			? { page_id: accountId, message: context.caption, url: context.imageUrl }
			: { page_id: accountId, message: context.caption }
	});
	if (!res.ok) throw new Error(res.error ?? `Gagal terbit ke Facebook (${channel.displayName})`);
	return findId(payload(res.data), ['post_id', 'id']);
}

async function instagramUserId(context: PublishContext) {
	const res = await executeComposioTool(context.composioKey!, {
		slug: 'INSTAGRAM_GET_USER_INFO',
		userId: context.workspaceId,
		arguments: { ig_user_id: 'me', fields: 'id,user_id,username' }
	});
	const id = res.ok ? findId(payload(res.data), ['user_id', 'id']) : null;
	if (!id) throw new Error(res.error ?? 'ID akun Instagram tidak terbaca dari Composio');
	return id;
}

async function publishToInstagram(plan: PublishPlan, context: PublishContext) {
	const { channel } = plan;
	const igUserId = await instagramUserId(context);
	const container = await executeComposioTool(context.composioKey!, {
		slug: 'INSTAGRAM_POST_IG_USER_MEDIA',
		userId: context.workspaceId,
		arguments: {
			ig_user_id: igUserId,
			image_url: context.imageUrl && jpegVariantUrl(context.imageUrl),
			caption: context.caption
		}
	});
	const creationId = findId(payload(container.data), ['id', 'creation_id']);
	if (!container.ok || !creationId) {
		throw new Error(
			container.error ?? `Gagal membuat kontainer media Instagram (${channel.displayName})`
		);
	}
	const published = await executeComposioTool(context.composioKey!, {
		slug: 'INSTAGRAM_POST_IG_USER_MEDIA_PUBLISH',
		userId: context.workspaceId,
		arguments: { ig_user_id: igUserId, creation_id: creationId }
	});
	if (!published.ok) {
		throw new Error(published.error ?? `Gagal terbit ke Instagram (${channel.displayName})`);
	}
	return findId(payload(published.data), ['id', 'media_id']);
}

type ZernioEntry = {
	platform?: unknown;
	status?: unknown;
	error?: unknown;
	platformPostId?: unknown;
};

async function publishViaZernio(plan: PublishPlan, context: PublishContext) {
	const { channel, accountId } = plan;
	const platform = channel.platform as SocialPlatform;
	const label = socialPlatformLabels[platform];
	const res = await fetch('https://zernio.com/api/v1/posts', {
		method: 'POST',
		headers: { Authorization: `Bearer ${context.zernioKey}`, 'Content-Type': 'application/json' },
		body: JSON.stringify({
			content: context.caption,
			platforms: [{ platform, accountId }],
			...(context.imageUrl ? { mediaItems: [{ type: 'image', url: context.imageUrl }] } : {}),
			publishNow: true
		}),
		signal: AbortSignal.timeout(zernioPublishTimeoutMs)
	}).catch((error: unknown) => {
		if (error instanceof Error && error.name === 'TimeoutError') {
			throw new Error(
				`Zernio belum menjawab dalam ${zernioPublishTimeoutMs / 1000} detik. Posting mungkin sudah tayang di ${label}; periksa di platform sebelum menerbitkan ulang.`
			);
		}
		throw error;
	});
	const raw = await res.text().catch(() => '');
	let body: Record<string, unknown>;
	try {
		body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
	} catch {
		body = {};
	}
	const post = (body.post ?? {}) as { _id?: unknown; platforms?: unknown };
	const listed = (value: unknown) => (Array.isArray(value) ? (value as ZernioEntry[]) : []);
	const entries = [...listed(post.platforms), ...listed(body.platformResults)].filter(
		(entry) => entry.platform === platform
	);
	const failed = entries.find((entry) => entry.status === 'failed' || entry.status === 'error');
	const unconfirmed = res.status === 207 && !entries.some((entry) => entry.status === 'published');
	if (!res.ok || failed || unconfirmed) {
		const reason =
			(typeof failed?.error === 'string' && failed.error) ||
			(typeof body.error === 'string' && body.error) ||
			(typeof body.message === 'string' && body.message) ||
			raw.slice(0, 120);
		throw new Error(`Gagal terbit ke ${label} (${res.status}): ${reason}`.slice(0, errorLimit));
	}
	const id = entries.map((entry) => entry.platformPostId).find((v) => typeof v === 'string' && v);
	const providerId = (post as { _id?: unknown })._id;
	return {
		externalId: typeof id === 'string' ? id : null,
		providerPostId: typeof providerId === 'string' && providerId ? providerId : null
	};
}

function publishToChannel(plan: PublishPlan, context: PublishContext) {
	const platform = plan.channel.platform as SocialPlatform;
	const composio = (id: Promise<string | null>) =>
		id.then((externalId) => ({ externalId, providerPostId: null }));
	if (platform === 'facebook') return composio(publishToFacebook(plan, context));
	if (platform === 'instagram') return composio(publishToInstagram(plan, context));
	return publishViaZernio(plan, context);
}

async function loadTargets(db: Database, workspaceId: string, postId: string) {
	return db
		.select({
			channelId: socialPostTargets.channelId,
			status: socialPostTargets.status,
			externalId: socialPostTargets.externalId,
			errorReason: socialPostTargets.errorReason,
			displayName: socialChannels.displayName
		})
		.from(socialPostTargets)
		.innerJoin(
			socialChannels,
			and(
				eq(socialChannels.workspaceId, socialPostTargets.workspaceId),
				eq(socialChannels.id, socialPostTargets.channelId)
			)
		)
		.where(
			and(eq(socialPostTargets.workspaceId, workspaceId), eq(socialPostTargets.postId, postId))
		)
		.orderBy(asc(socialPostTargets.channelId));
}

async function resolveImageUrl(db: Database, input: PublishInput, posterId: string | null) {
	if (input.imageUrl || !posterId) return input.imageUrl;
	const [poster] = await db
		.select({ renderFileId: posters.renderFileId })
		.from(posters)
		.where(and(eq(posters.workspaceId, input.workspaceId), eq(posters.id, posterId)));
	if (!poster?.renderFileId) return undefined;
	const origin = (input.publicOrigin ?? 'https://nacell-id.vercel.app').replace(/\/$/, '');
	return `${origin}/api/medsos/media/${signMediaToken(input.workspaceId, poster.renderFileId)}`;
}

async function failPost(db: Database, workspaceId: string, postId: string, message: string) {
	const [updated] = await db
		.update(socialPosts)
		.set({
			status: 'gagal',
			errorReason: message.slice(0, errorLimit),
			version: sql`${socialPosts.version} + 1`,
			updatedAt: sql`now()`
		})
		.where(
			and(
				eq(socialPosts.workspaceId, workspaceId),
				eq(socialPosts.id, postId),
				eq(socialPosts.status, 'menerbitkan')
			)
		)
		.returning({ id: socialPosts.id });
	return Boolean(updated);
}

export async function failClaimedPost(
	db: Database,
	workspaceId: string,
	postId: string,
	message: string
) {
	const failed = await failPost(db, workspaceId, postId, message);
	if (!failed) return false;
	await db
		.update(socialPostTargets)
		.set({ status: 'gagal', errorReason: uncertainMessage })
		.where(
			and(
				eq(socialPostTargets.workspaceId, workspaceId),
				eq(socialPostTargets.postId, postId),
				eq(socialPostTargets.status, 'menerbitkan')
			)
		);
	return true;
}

type Prepared =
	| {
			kind: 'ready';
			previousStatus: SocialPostStatus;
			previousVersion: number;
			context: PublishContext;
			plans: PublishPlan[];
	  }
	| { kind: 'invalid'; previousStatus: SocialPostStatus; previousVersion: number; message: string };

async function prepare(
	db: Database,
	input: PublishInput,
	mode: 'direct' | 'claimed'
): Promise<Prepared> {
	const [post] = await db
		.select()
		.from(socialPosts)
		.where(and(eq(socialPosts.workspaceId, input.workspaceId), eq(socialPosts.id, input.postId)))
		.for('update');
	if (!post) throw new ActionError('Posting tidak ditemukan');
	if (mode === 'claimed' && post.status !== 'menerbitkan') {
		throw new ActionError('Posting ini tidak sedang diantrekan untuk diterbitkan');
	}
	if (mode === 'direct' && !publishableStatuses.includes(post.status)) {
		throw new ActionError(
			post.status === 'menerbitkan'
				? 'Posting ini sedang diterbitkan'
				: 'Hanya posting Draf, Terjadwal, atau Gagal yang bisa diterbitkan'
		);
	}

	const targets = await loadTargets(db, input.workspaceId, input.postId);
	if (targets.length === 0) {
		throw new ActionError('Pilih minimal satu kanal target sebelum menerbitkan');
	}
	const pendingIds = targets
		.filter((target) => retryableTargetStatuses.includes(target.status))
		.map((target) => target.channelId);
	const channels = pendingIds.length
		? await db
				.select()
				.from(socialChannels)
				.where(
					and(
						eq(socialChannels.workspaceId, input.workspaceId),
						inArray(socialChannels.id, pendingIds)
					)
				)
				.orderBy(asc(socialChannels.id))
		: [];
	if (channels.length !== pendingIds.length) {
		throw new ActionError('Satu atau lebih kanal target tidak ditemukan');
	}

	const imageUrl = await resolveImageUrl(db, input, post.posterId);
	const composioKey = config.oauthEnv.COMPOSIO_API_KEY;
	const zernioKey = config.oauthEnv.ZERNIO_API_KEY;
	const problems: Array<{ channelId: string; message: string }> = [];
	const plans: PublishPlan[] = [];
	for (const channel of channels) {
		const platform = channel.platform as SocialPlatform;
		const accountId = channel.externalPageId ?? channel.externalAccountId;
		const keyMissing =
			platform === 'facebook' || platform === 'instagram'
				? !composioKey && 'COMPOSIO_API_KEY belum dikonfigurasi'
				: !zernioKey && 'ZERNIO_API_KEY belum dikonfigurasi';
		const message =
			(channel.status !== 'aktif' &&
				`Kanal ${channel.displayName} (${socialPlatformLabels[platform]}) belum aktif`) ||
			(!accountId && `Kanal ${channel.displayName} belum memiliki ID akun/halaman`) ||
			platformRuleError(platform, post.caption, Boolean(imageUrl)) ||
			keyMissing ||
			null;
		if (message) problems.push({ channelId: channel.id, message });
		else plans.push({ channel, accountId: accountId! });
	}

	if (problems.length > 0) {
		const summary = problems.map((problem) => problem.message).join('; ');
		if (mode === 'direct') throw new ActionError(summary.slice(0, errorLimit));
		for (const problem of problems) {
			await db
				.update(socialPostTargets)
				.set({ status: 'gagal', errorReason: problem.message.slice(0, errorLimit) })
				.where(
					and(
						eq(socialPostTargets.workspaceId, input.workspaceId),
						eq(socialPostTargets.postId, input.postId),
						eq(socialPostTargets.channelId, problem.channelId)
					)
				);
		}
		await failPost(db, input.workspaceId, input.postId, summary);
		return {
			kind: 'invalid',
			previousStatus: post.status as SocialPostStatus,
			previousVersion: post.version,
			message: summary.slice(0, errorLimit)
		};
	}

	if (mode === 'direct') {
		await db
			.update(socialPosts)
			.set({ status: 'menerbitkan', updatedAt: sql`now()` })
			.where(and(eq(socialPosts.workspaceId, input.workspaceId), eq(socialPosts.id, input.postId)));
	}
	return {
		kind: 'ready',
		previousStatus: post.status as SocialPostStatus,
		previousVersion: post.version,
		context: {
			workspaceId: input.workspaceId,
			caption: post.caption,
			imageUrl,
			composioKey,
			zernioKey
		},
		plans
	};
}

async function claimTarget(db: Database, workspaceId: string, postId: string, channelId: string) {
	const claimed = await db
		.update(socialPostTargets)
		.set({ status: 'menerbitkan', errorReason: null })
		.where(
			and(
				eq(socialPostTargets.workspaceId, workspaceId),
				eq(socialPostTargets.postId, postId),
				eq(socialPostTargets.channelId, channelId),
				inArray(socialPostTargets.status, retryableTargetStatuses)
			)
		)
		.returning({ channelId: socialPostTargets.channelId });
	if (claimed.length === 0) return false;
	await db
		.update(socialPosts)
		.set({ updatedAt: sql`now()` })
		.where(and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, postId)));
	return true;
}

async function recordTarget(
	db: Database,
	workspaceId: string,
	postId: string,
	result: PublishTargetResult
) {
	await db
		.update(socialPostTargets)
		.set({
			status: result.status,
			externalId: result.externalId,
			providerPostId: result.providerPostId,
			errorReason: result.error,
			publishedAt: result.status === 'terbit' ? sql`now()` : null
		})
		.where(
			and(
				eq(socialPostTargets.workspaceId, workspaceId),
				eq(socialPostTargets.postId, postId),
				eq(socialPostTargets.channelId, result.channelId),
				eq(socialPostTargets.status, 'menerbitkan')
			)
		);
}

async function finalize(db: Database, workspaceId: string, postId: string) {
	const targets = await loadTargets(db, workspaceId, postId);
	if (targets.some((target) => target.status === 'menerbitkan')) {
		return { status: 'menerbitkan' as SocialPostStatus, message: null, version: null };
	}
	const failures = targets.filter((target) => target.status !== 'terbit');
	const published = targets.length - failures.length;
	const message =
		failures.length === 0
			? null
			: `${published > 0 ? `Terbit di ${published} dari ${targets.length} kanal. ` : ''}Gagal: ${failures
					.map((target) => `${target.displayName}: ${target.errorReason ?? 'belum diterbitkan'}`)
					.join('; ')}`.slice(0, errorLimit);
	const status: SocialPostStatus = failures.length === 0 ? 'terbit' : 'gagal';
	const [updated] = await db
		.update(socialPosts)
		.set({
			status,
			errorReason: message,
			version: sql`${socialPosts.version} + 1`,
			updatedAt: sql`now()`
		})
		.where(
			and(
				eq(socialPosts.workspaceId, workspaceId),
				eq(socialPosts.id, postId),
				eq(socialPosts.status, 'menerbitkan')
			)
		)
		.returning({ version: socialPosts.version });
	return { status, message, version: updated?.version ?? null };
}

async function runPublish(
	run: PublishRunner,
	input: PublishInput,
	mode: 'direct' | 'claimed'
): Promise<PublishOutcome> {
	const prepared = await run((db) => prepare(db, input, mode));
	if (prepared.kind === 'invalid') {
		return {
			previousStatus: prepared.previousStatus,
			previousVersion: prepared.previousVersion,
			nextVersion: prepared.previousVersion + 1,
			status: 'gagal',
			message: prepared.message,
			results: []
		};
	}

	const results: PublishTargetResult[] = [];
	for (const plan of prepared.plans) {
		const channelId = plan.channel.id;
		const platform = plan.channel.platform as SocialPlatform;
		const claimed = await run((db) => claimTarget(db, input.workspaceId, input.postId, channelId));
		if (!claimed) continue;
		let result: PublishTargetResult;
		try {
			const ids = await publishToChannel(plan, prepared.context);
			result = { channelId, platform, status: 'terbit', ...ids, error: null };
		} catch (error) {
			result = {
				channelId,
				platform,
				status: 'gagal',
				externalId: null,
				providerPostId: null,
				error: errorText(error)
			};
		}
		await run((db) => recordTarget(db, input.workspaceId, input.postId, result));
		results.push(result);
	}

	const final = await run((db) => finalize(db, input.workspaceId, input.postId));
	return {
		previousStatus: prepared.previousStatus,
		previousVersion: prepared.previousVersion,
		nextVersion: final.version ?? prepared.previousVersion + 1,
		status: final.status,
		message: final.message,
		results
	};
}

export async function publishSocialPost(db: Database, input: PublishInput) {
	await db.execute(sql`SET LOCAL idle_in_transaction_session_timeout = '90s'`);
	const outcome = await runPublish((work) => work(db), input, 'direct');
	if (outcome.status === 'gagal' && !outcome.results.some((result) => result.status === 'terbit')) {
		throw new ActionError(outcome.message ?? 'Posting gagal diterbitkan');
	}
	return outcome;
}

export function publishClaimedPost(pool: pg.Pool, input: PublishInput) {
	return runPublish(
		(work) => withWorkspaceAsSystem(pool, input.workspaceId, work),
		input,
		'claimed'
	);
}
