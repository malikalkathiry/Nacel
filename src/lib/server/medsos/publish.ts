import { createHmac, timingSafeEqual } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { socialPlatformLabels, type SocialPlatform } from '../../medsos/posts.js';
import { config } from '../config.js';
import type { Database } from '../db/context.js';
import { posters, socialChannels, socialPosts, socialPostTargets } from '../db/schema.js';
import { ActionError } from '../gateway/types.js';
import type { SecretsKeyRing } from '../vault/crypto.js';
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

export async function publishSocialPost(
	db: Database,
	input: {
		workspaceId: string;
		postId: string;
		imageUrl?: string;
		publicOrigin?: string;
	}
) {
	const [existing] = await db
		.select()
		.from(socialPosts)
		.where(and(eq(socialPosts.workspaceId, input.workspaceId), eq(socialPosts.id, input.postId)))
		.for('update');
	if (!existing) throw new ActionError('Posting tidak ditemukan');
	if (existing.status !== 'draf' && existing.status !== 'terjadwal') {
		throw new ActionError('Hanya posting Draf atau Terjadwal yang bisa diterbitkan');
	}

	let resolvedImageUrl = input.imageUrl;
	if (!resolvedImageUrl && existing.posterId) {
		const [poster] = await db
			.select({ renderFileId: posters.renderFileId })
			.from(posters)
			.where(and(eq(posters.workspaceId, input.workspaceId), eq(posters.id, existing.posterId)));
		if (poster?.renderFileId) {
			const origin = (input.publicOrigin ?? 'https://nacell-id.vercel.app').replace(/\/$/, '');
			const token = signMediaToken(input.workspaceId, poster.renderFileId);
			resolvedImageUrl = `${origin}/api/medsos/media/${token}`;
		}
	}

	const targetRows = await db
		.select({ channelId: socialPostTargets.channelId })
		.from(socialPostTargets)
		.where(
			and(
				eq(socialPostTargets.workspaceId, input.workspaceId),
				eq(socialPostTargets.postId, input.postId)
			)
		);
	const channelIds = [...new Set(targetRows.map((r) => r.channelId))];
	if (channelIds.length === 0) {
		throw new ActionError('Pilih minimal satu kanal target sebelum menerbitkan');
	}

	const channels = await db
		.select()
		.from(socialChannels)
		.where(
			and(eq(socialChannels.workspaceId, input.workspaceId), inArray(socialChannels.id, channelIds))
		);
	if (channels.length !== channelIds.length) {
		throw new ActionError('Satu atau lebih kanal target tidak ditemukan');
	}

	const composioKey = config.oauthEnv.COMPOSIO_API_KEY;
	const zernioKey = config.oauthEnv.ZERNIO_API_KEY;
	const results: Array<{ channelId: string; platform: string; externalId?: string }> = [];

	for (const ch of channels) {
		if (ch.status !== 'aktif') {
			throw new ActionError(
				`Kanal ${ch.displayName} (${socialPlatformLabels[ch.platform as SocialPlatform]}) belum aktif`
			);
		}
		const accountId = ch.externalPageId ?? ch.externalAccountId;
		if (!accountId) {
			throw new ActionError(`Kanal ${ch.displayName} belum memiliki ID akun/halaman`);
		}

		if (ch.platform === 'facebook') {
			if (!composioKey) throw new ActionError('COMPOSIO_API_KEY belum dikonfigurasi');
			const res = await executeComposioTool(composioKey, {
				slug: resolvedImageUrl ? 'FACEBOOK_CREATE_PHOTO_POST' : 'FACEBOOK_CREATE_POST',
				userId: input.workspaceId,
				arguments: resolvedImageUrl
					? { page_id: accountId, message: existing.caption, url: resolvedImageUrl }
					: { page_id: accountId, message: existing.caption }
			});
			if (!res.ok) {
				throw new ActionError(res.error ?? `Gagal terbit ke Facebook (${ch.displayName})`);
			}
			results.push({ channelId: ch.id, platform: ch.platform });
		} else if (ch.platform === 'instagram') {
			if (!composioKey) throw new ActionError('COMPOSIO_API_KEY belum dikonfigurasi');
			if (!resolvedImageUrl) {
				throw new ActionError('Instagram mewajibkan gambar/poster terender untuk diterbitkan');
			}
			const container = await executeComposioTool(composioKey, {
				slug: 'INSTAGRAM_CREATE_MEDIA_CONTAINER',
				userId: input.workspaceId,
				arguments: {
					ig_user_id: accountId,
					image_url: resolvedImageUrl,
					caption: existing.caption
				}
			});
			const containerData = (container.data.data ?? container.data) as Record<string, unknown>;
			const creationId =
				typeof containerData.id === 'string'
					? containerData.id
					: typeof containerData.creation_id === 'string'
						? containerData.creation_id
						: null;
			if (!container.ok || !creationId) {
				throw new ActionError(
					container.error ?? `Gagal membuat kontainer media Instagram (${ch.displayName})`
				);
			}
			const pub = await executeComposioTool(composioKey, {
				slug: 'INSTAGRAM_CREATE_POST',
				userId: input.workspaceId,
				arguments: { ig_user_id: accountId, creation_id: creationId }
			});
			if (!pub.ok) {
				throw new ActionError(pub.error ?? `Gagal terbit ke Instagram (${ch.displayName})`);
			}
			results.push({ channelId: ch.id, platform: ch.platform, externalId: creationId });
		} else if (ch.platform === 'threads' || ch.platform === 'tiktok') {
			if (!zernioKey) throw new ActionError('ZERNIO_API_KEY belum dikonfigurasi');
			const res = await fetch('https://zernio.com/api/v1/posts', {
				method: 'POST',
				headers: {
					Authorization: `Bearer ${zernioKey}`,
					'Content-Type': 'application/json'
				},
				body: JSON.stringify({
					content: existing.caption,
					platforms: [{ platform: ch.platform, accountId }],
					...(resolvedImageUrl ? { mediaItems: [{ type: 'image', url: resolvedImageUrl }] } : {}),
					publishNow: true
				}),
				signal: AbortSignal.timeout(15_000)
			});
			if (!res.ok) {
				const errText = await res.text().catch(() => '');
				throw new ActionError(
					`Gagal terbit ke ${socialPlatformLabels[ch.platform as SocialPlatform]} (${res.status}): ${errText.slice(0, 120)}`
				);
			}
			results.push({ channelId: ch.id, platform: ch.platform });
		}
	}

	await db
		.update(socialPosts)
		.set({
			status: 'terbit',
			errorReason: null,
			version: sql`${socialPosts.version} + 1`,
			updatedAt: sql`now()`
		})
		.where(and(eq(socialPosts.workspaceId, input.workspaceId), eq(socialPosts.id, existing.id)));

	return {
		previousStatus: existing.status,
		previousVersion: existing.version,
		nextVersion: existing.version + 1,
		results
	};
}
