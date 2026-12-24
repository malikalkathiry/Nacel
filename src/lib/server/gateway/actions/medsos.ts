import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	channelMonitoringCapabilities,
	medsosOAuthSecretKind,
	platformRuleError,
	requiresPageSelection,
	socialChannelSettableStatuses,
	socialChannelStatusLabels,
	socialOAuthPlatforms,
	socialPlatformLabels,
	socialPlatforms,
	type SocialChannelStatus,
	type SocialPlatform
} from '../../../medsos/posts.js';
import type { Database } from '../../db/context.js';
import { config } from '../../config.js';
import {
	posters,
	socialChannels,
	socialOauthStates,
	socialPosts,
	socialPostTargets
} from '../../db/schema.js';
import { managedOAuthScopes } from '../../medsos/managed-oauth.js';
import { publishSocialPost } from '../../medsos/publish.js';
import { platformUnpublishLimits, unpublishFromPlatform } from '../../medsos/unpublish.js';
import { deleteSecret, hasSecret } from '../../vault/index.js';
import { ActionError, type ActionDefinition, type BaseTarget } from '../types.js';
import { define, optionalText, provenance, text } from './shared.js';

const isoDatetime = z
	.string()
	.trim()
	.refine((v) => !Number.isNaN(Date.parse(v)), { message: 'Format waktu jadwal tidak valid' })
	.transform((v) => new Date(v).toISOString());

const channelIdsSchema = z
	.array(z.uuid())
	.min(1)
	.max(20)
	.transform((ids) => [...new Set(ids)].sort());

async function resolvePostTargets(
	db: Database,
	postId: string,
	overrideChannels?: string[],
	overridePosterId?: string | null
): Promise<BaseTarget[]> {
	const [post] = await db
		.select({ posterId: socialPosts.posterId })
		.from(socialPosts)
		.where(eq(socialPosts.id, postId));
	const channelRows = overrideChannels
		? overrideChannels.map((id) => ({ channelId: id }))
		: await db
				.select({ channelId: socialPostTargets.channelId })
				.from(socialPostTargets)
				.where(eq(socialPostTargets.postId, postId))
				.orderBy(asc(socialPostTargets.channelId));
	const uniqueChannels = [...new Set(channelRows.map((row) => row.channelId))].sort();
	const posterId = overridePosterId !== undefined ? overridePosterId : (post?.posterId ?? null);

	return [
		{ table: 'social_posts', id: postId },
		...uniqueChannels.map((id) => ({ table: 'social_channels' as const, id })),
		...(posterId ? [{ table: 'posters' as const, id: posterId }] : [])
	];
}

async function requireOAuthToken(db: Database, workspaceId: string, channelId: string) {
	const connected = await hasSecret(db, {
		workspaceId,
		kind: medsosOAuthSecretKind(channelId)
	});
	if (!connected) {
		throw new ActionError('Sambungkan OAuth kanal ini di Koneksi sebelum mengaktifkannya');
	}
}

async function assertPlatformRules(
	db: Database,
	workspaceId: string,
	input: { channelIds: string[]; caption: string; posterId?: string | null; checkImage?: boolean }
) {
	if (input.channelIds.length === 0) return;
	const channels = await db
		.select({ platform: socialChannels.platform })
		.from(socialChannels)
		.where(
			and(eq(socialChannels.workspaceId, workspaceId), inArray(socialChannels.id, input.channelIds))
		);
	let hasImage = true;
	if (input.checkImage) {
		const [poster] = input.posterId
			? await db
					.select({ renderFileId: posters.renderFileId })
					.from(posters)
					.where(and(eq(posters.workspaceId, workspaceId), eq(posters.id, input.posterId)))
			: [];
		hasImage = Boolean(poster?.renderFileId);
	}
	const messages = new Set<string>();
	for (const channel of channels) {
		const message = platformRuleError(channel.platform as SocialPlatform, input.caption, hasImage);
		if (message) messages.add(message);
	}
	if (messages.size > 0) throw new ActionError([...messages].join(' '));
}

const socialChannelCreate = define({
	type: 'social_channel.create',
	risk: 'R1',
	schema: z
		.object({
			platform: z.enum(socialPlatforms),
			displayName: text(80),
			handle: text(120),
			pageName: optionalText(120),
			note: optionalText(300)
		})
		.strict(),
	describe: (params) => {
		const platform = socialPlatformLabels[params.platform];
		const needsPage = requiresPageSelection(params.platform) && !params.pageName;
		return {
			summary: `Tambah kanal ${platform}: ${params.displayName} (${params.handle})`,
			impacts: needsPage
				? ['Kanal berstatus Pilih Page dan baru bisa dipakai setelah OAuth tersambung di Koneksi.']
				: [
						'Kanal terdaftar berstatus Perlu sambung ulang dan baru bisa dijadwalkan setelah OAuth tersambung di Koneksi.'
					]
		};
	},
	execute: async (db, params, context) => {
		const needsPage = requiresPageSelection(params.platform) && !params.pageName;
		const status = needsPage ? 'pilih_halaman' : 'perlu_sambung_ulang';
		const inserted = await db
			.insert(socialChannels)
			.values({
				workspaceId: context.workspaceId,
				platform: params.platform,
				displayName: params.displayName,
				handle: params.handle,
				pageName: params.pageName ?? null,
				status,
				note: params.note ?? null,
				...provenance(context)
			})
			.onConflictDoNothing()
			.returning({ id: socialChannels.id, version: socialChannels.version });
		if (!inserted[0]) {
			throw new ActionError('Kanal dengan platform dan handle ini sudah terdaftar');
		}
		return {
			entityType: 'social_channel',
			entityId: inserted[0].id,
			before: null,
			after: {
				platform: params.platform,
				displayName: params.displayName,
				handle: params.handle,
				pageName: params.pageName ?? null,
				status
			}
		};
	}
});

const socialChannelSelectPage = define({
	type: 'social_channel.select_page',
	risk: 'R1',
	schema: z
		.object({
			channelId: z.uuid(),
			pageName: text(120)
		})
		.strict(),
	baseTargets: (params) => [{ table: 'social_channels', id: params.channelId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ displayName: socialChannels.displayName })
			.from(socialChannels)
			.where(eq(socialChannels.id, params.channelId));
		return {
			summary: `Pilih Page "${params.pageName}" untuk ${row?.displayName ?? 'kanal'}`,
			impacts: ['Mengaktifkan kanal sehingga bisa dipilih sebagai target jadwal posting.']
		};
	},
	execute: async (db, params, context) => {
		const [existing] = await db
			.select()
			.from(socialChannels)
			.where(
				and(
					eq(socialChannels.workspaceId, context.workspaceId),
					eq(socialChannels.id, params.channelId)
				)
			)
			.for('update');
		if (!existing) throw new ActionError('Kanal tidak ditemukan');
		if (!requiresPageSelection(existing.platform as (typeof socialPlatforms)[number])) {
			throw new ActionError('Platform ini tidak memerlukan pemilihan Page');
		}
		if (existing.status !== 'pilih_halaman') {
			throw new ActionError('Hanya kanal berstatus Pilih Page yang bisa memilih Page');
		}
		await requireOAuthToken(db, context.workspaceId, existing.id);

		const matchedPage = Array.isArray(existing.availablePages)
			? existing.availablePages.find((p) => p.name === params.pageName || p.id === params.pageName)
			: undefined;
		const resolvedPageName = matchedPage ? matchedPage.name : params.pageName;

		await db
			.update(socialChannels)
			.set({
				pageName: resolvedPageName,
				...(matchedPage
					? {
							externalPageId: matchedPage.id,
							externalAccountId: matchedPage.id
						}
					: {}),
				status: 'aktif',
				version: sql`${socialChannels.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(socialChannels.workspaceId, context.workspaceId),
					eq(socialChannels.id, params.channelId)
				)
			);

		return {
			entityType: 'social_channel',
			entityId: existing.id,
			before: { status: existing.status, pageName: existing.pageName, version: existing.version },
			after: { status: 'aktif', pageName: resolvedPageName, version: existing.version + 1 }
		};
	}
});

const oauthPageSchema = z
	.object({
		id: text(128),
		name: text(120),
		username: optionalText(120).nullable().optional()
	})
	.strict();

const socialChannelConnectOAuth = define({
	type: 'social_channel.connect_oauth',
	risk: 'R1',
	userOnly: true,
	schema: z
		.object({
			platform: z.enum(socialOAuthPlatforms),
			channelId: z.uuid().optional(),
			displayName: text(80),
			handle: text(120),
			externalAccountId: text(128),
			availablePages: z.array(oauthPageSchema).max(25).default([]),
			oauthScopes: optionalText(500),
			tokenExpiresAt: isoDatetime.optional()
		})
		.strict(),
	resolveBaseTargets: async (params, db) => {
		if (params.channelId) {
			return [{ table: 'social_channels', id: params.channelId }];
		}
		const [existing] = await db
			.select({ id: socialChannels.id })
			.from(socialChannels)
			.where(
				and(
					eq(socialChannels.platform, params.platform),
					sql`lower(btrim(${socialChannels.handle})) = lower(btrim(${params.handle}))`
				)
			);
		return existing ? [{ table: 'social_channels', id: existing.id }] : [];
	},
	describe: (params) => {
		const platform = socialPlatformLabels[params.platform];
		const needsPage = requiresPageSelection(params.platform);
		return {
			summary: `Sambungkan kanal ${platform} via OAuth: ${params.displayName} (${params.handle})`,
			impacts: [
				needsPage
					? 'Menyimpan metadata kanal dari OAuth dan menunggu pemilihan Page sebelum aktif; tanpa posting keluar.'
					: 'Mengaktifkan kanal dari OAuth untuk penjadwalan internal; tanpa posting keluar.',
				'Token akses dan refresh disimpan terenkripsi di brankas terpisah, bukan di payload usulan.'
			]
		};
	},
	execute: async (db, params, context) => {
		const needsPage = requiresPageSelection(params.platform);
		if (needsPage && params.availablePages.length === 0) {
			throw new ActionError('Akun tidak memiliki Page atau akun bisnis untuk dipilih');
		}

		const [existing] = params.channelId
			? await db
					.select()
					.from(socialChannels)
					.where(
						and(
							eq(socialChannels.workspaceId, context.workspaceId),
							eq(socialChannels.id, params.channelId)
						)
					)
					.for('update')
			: await db
					.select()
					.from(socialChannels)
					.where(
						and(
							eq(socialChannels.workspaceId, context.workspaceId),
							eq(socialChannels.platform, params.platform),
							sql`lower(btrim(${socialChannels.handle})) = lower(btrim(${params.handle}))`
						)
					)
					.for('update');

		if (params.channelId && !existing) {
			throw new ActionError('Kanal tidak ditemukan');
		}
		if (existing && existing.platform !== params.platform) {
			throw new ActionError('Platform kanal tidak sesuai dengan penyedia OAuth');
		}

		const normalizedPages = params.availablePages.map((p) => ({
			id: p.id,
			name: p.name,
			...(p.username ? { username: p.username } : {})
		}));

		const matchedExistingPage =
			needsPage && existing?.pageName
				? normalizedPages.find(
						(p) =>
							(existing.externalPageId && p.id === existing.externalPageId) ||
							p.name === existing.pageName
					)
				: undefined;

		const nextPageName = needsPage ? (matchedExistingPage?.name ?? null) : null;
		const nextPageId = needsPage ? (matchedExistingPage?.id ?? null) : null;
		const nextStatus = needsPage && !nextPageName ? 'pilih_halaman' : 'aktif';
		const tokenExpiresAt = params.tokenExpiresAt ? new Date(params.tokenExpiresAt) : null;

		if (existing) {
			try {
				await db
					.update(socialChannels)
					.set({
						displayName: params.displayName,
						handle: params.handle,
						pageName: nextPageName,
						status: nextStatus,
						note: null,
						externalAccountId: nextPageId ?? params.externalAccountId,
						externalPageId: nextPageId,
						availablePages: normalizedPages,
						tokenExpiresAt,
						oauthConnectedAt: sql`now()`,
						oauthScopes: params.oauthScopes ?? null,
						version: sql`${socialChannels.version} + 1`,
						updatedAt: sql`now()`
					})
					.where(
						and(
							eq(socialChannels.workspaceId, context.workspaceId),
							eq(socialChannels.id, existing.id)
						)
					);
			} catch (error) {
				const pgCode =
					(error as { code?: string; cause?: { code?: string } })?.code ??
					(error as { cause?: { code?: string } })?.cause?.code;
				if (pgCode === '23505') {
					throw new ActionError('Handle kanal ini sudah dipakai oleh kanal lain');
				}
				throw error;
			}
			return {
				entityType: 'social_channel',
				entityId: existing.id,
				before: {
					status: existing.status,
					handle: existing.handle,
					pageName: existing.pageName,
					version: existing.version
				},
				after: {
					platform: params.platform,
					displayName: params.displayName,
					handle: params.handle,
					pageName: nextPageName,
					status: nextStatus,
					version: existing.version + 1
				}
			};
		}

		const inserted = await db
			.insert(socialChannels)
			.values({
				workspaceId: context.workspaceId,
				platform: params.platform,
				displayName: params.displayName,
				handle: params.handle,
				pageName: nextPageName,
				status: nextStatus,
				externalAccountId: params.externalAccountId,
				externalPageId: nextPageId,
				availablePages: normalizedPages,
				tokenExpiresAt,
				oauthConnectedAt: sql`now()`,
				oauthScopes: params.oauthScopes ?? null,
				...provenance(context)
			})
			.onConflictDoNothing()
			.returning({ id: socialChannels.id });

		if (!inserted[0]) {
			throw new ActionError('Kanal dengan platform dan handle ini sudah terdaftar');
		}

		return {
			entityType: 'social_channel',
			entityId: inserted[0].id,
			before: null,
			after: {
				platform: params.platform,
				displayName: params.displayName,
				handle: params.handle,
				pageName: nextPageName,
				status: nextStatus
			}
		};
	}
});

const socialChannelSetStatus = define({
	type: 'social_channel.set_status',
	risk: 'R1',
	schema: z
		.object({
			channelId: z.uuid(),
			status: z.enum(socialChannelSettableStatuses),
			note: z.string().trim().max(300).nullable().optional()
		})
		.strict(),
	baseTargets: (params) => [{ table: 'social_channels', id: params.channelId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ displayName: socialChannels.displayName })
			.from(socialChannels)
			.where(eq(socialChannels.id, params.channelId));
		return {
			summary: `Ubah status kanal ${row?.displayName ?? ''} ke ${socialChannelStatusLabels[params.status]}`,
			impacts:
				params.status === 'aktif'
					? ['Kanal kembali aktif untuk penjadwalan posting internal.']
					: ['Kanal tidak dapat dipakai untuk penjadwalan baru; usulan R2 terkait menjadi basi.']
		};
	},
	execute: async (db, params, context) => {
		const [existing] = await db
			.select()
			.from(socialChannels)
			.where(
				and(
					eq(socialChannels.workspaceId, context.workspaceId),
					eq(socialChannels.id, params.channelId)
				)
			)
			.for('update');
		if (!existing) throw new ActionError('Kanal tidak ditemukan');
		if (existing.status === 'pilih_halaman' && !existing.pageName) {
			throw new ActionError(
				'Pilih Page Facebook/Instagram terlebih dahulu sebelum mengubah status'
			);
		}
		if (
			params.status === 'aktif' &&
			existing.status === 'perlu_sambung_ulang' &&
			managedOAuthScopes.includes(existing.oauthScopes ?? '')
		) {
			throw new ActionError(
				'Kanal ini perlu disambung ulang lewat Koneksi; statusnya tidak bisa dipulihkan manual'
			);
		}
		if (params.status === 'aktif' && existing.status !== 'aktif') {
			await requireOAuthToken(db, context.workspaceId, existing.id);
		}

		const nextNote = params.note !== undefined ? (params.note ? params.note : null) : existing.note;

		await db
			.update(socialChannels)
			.set({
				status: params.status,
				note: nextNote,
				version: sql`${socialChannels.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(socialChannels.workspaceId, context.workspaceId),
					eq(socialChannels.id, params.channelId)
				)
			);

		return {
			entityType: 'social_channel',
			entityId: existing.id,
			before: { status: existing.status, note: existing.note, version: existing.version },
			after: { status: params.status, note: nextNote, version: existing.version + 1 }
		};
	}
});

const socialChannelUpdateMonitoring = define({
	type: 'social_channel.update_monitoring',
	risk: 'R1',
	userOnly: true,
	schema: z
		.object({
			channelId: z.uuid(),
			monitorComments: z.boolean(),
			monitorMentions: z.boolean(),
			monitorWeeklyInsights: z.boolean(),
			allowSchedulePosts: z.boolean()
		})
		.strict(),
	baseTargets: (params) => [{ table: 'social_channels', id: params.channelId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ displayName: socialChannels.displayName })
			.from(socialChannels)
			.where(eq(socialChannels.id, params.channelId));
		const activeItems = [
			params.monitorComments ? 'komentar baru' : null,
			params.monitorMentions ? 'mention' : null,
			params.monitorWeeklyInsights ? 'insight mingguan' : null,
			params.allowSchedulePosts ? 'jadwal posting (R2)' : null
		].filter((v): v is string => v !== null);
		return {
			summary: `Atur pantauan kanal ${row?.displayName ?? ''}`,
			impacts: [
				activeItems.length > 0
					? `Aktifkan: ${activeItems.join(', ')}.`
					: 'Nonaktifkan seluruh pantauan dan penjadwalan pada kanal ini.',
				'Setiap penjadwalan posting ke luar tetap memerlukan persetujuan R2.'
			]
		};
	},
	execute: async (db, params, context) => {
		const [existing] = await db
			.select()
			.from(socialChannels)
			.where(
				and(
					eq(socialChannels.workspaceId, context.workspaceId),
					eq(socialChannels.id, params.channelId)
				)
			)
			.for('update');
		if (!existing) throw new ActionError('Kanal tidak ditemukan');

		const hasOAuthToken = await hasSecret(db, {
			workspaceId: context.workspaceId,
			kind: medsosOAuthSecretKind(existing.id)
		});
		const caps = channelMonitoringCapabilities({
			platform: existing.platform as SocialPlatform,
			status: existing.status as SocialChannelStatus,
			hasOAuthToken,
			oauthScopes: existing.oauthScopes
		});

		if (params.monitorComments && !caps.comments.available) {
			throw new ActionError(
				caps.comments.reason ?? 'Pantauan komentar baru membutuhkan izin tambahan'
			);
		}
		if (params.monitorMentions && !caps.mentions.available) {
			throw new ActionError(caps.mentions.reason ?? 'Pantauan mention membutuhkan izin tambahan');
		}
		if (params.monitorWeeklyInsights && !caps.weeklyInsights.available) {
			throw new ActionError(
				caps.weeklyInsights.reason ?? 'Pantauan insight mingguan membutuhkan izin tambahan'
			);
		}

		await db
			.update(socialChannels)
			.set({
				monitorComments: params.monitorComments,
				monitorMentions: params.monitorMentions,
				monitorWeeklyInsights: params.monitorWeeklyInsights,
				allowSchedulePosts: params.allowSchedulePosts,
				version: sql`${socialChannels.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(socialChannels.workspaceId, context.workspaceId),
					eq(socialChannels.id, params.channelId)
				)
			);

		return {
			entityType: 'social_channel',
			entityId: existing.id,
			before: {
				monitorComments: existing.monitorComments,
				monitorMentions: existing.monitorMentions,
				monitorWeeklyInsights: existing.monitorWeeklyInsights,
				allowSchedulePosts: existing.allowSchedulePosts,
				version: existing.version
			},
			after: {
				monitorComments: params.monitorComments,
				monitorMentions: params.monitorMentions,
				monitorWeeklyInsights: params.monitorWeeklyInsights,
				allowSchedulePosts: params.allowSchedulePosts,
				version: existing.version + 1
			}
		};
	}
});

const socialPostCreateDraft = define({
	type: 'social_post.create_draft',
	risk: 'R1',
	schema: z
		.object({
			title: text(120),
			caption: text(2200),
			channelIds: channelIdsSchema,
			posterId: z.uuid().optional(),
			scheduledAt: isoDatetime.optional()
		})
		.strict(),
	resolveBaseTargets: (params) =>
		Promise.resolve([
			...params.channelIds.map((id) => ({ table: 'social_channels' as const, id })),
			...(params.posterId ? [{ table: 'posters' as const, id: params.posterId }] : [])
		]),
	describe: (params) => ({
		summary: `Buat draf posting "${params.title}"`,
		impacts: [
			`Menyimpan draf untuk ${params.channelIds.length} kanal target. Tidak memposting ke medsos.`
		]
	}),
	execute: async (db, params, context) => {
		const channels = await db
			.select({ id: socialChannels.id })
			.from(socialChannels)
			.where(
				and(
					eq(socialChannels.workspaceId, context.workspaceId),
					inArray(socialChannels.id, params.channelIds)
				)
			)
			.orderBy(asc(socialChannels.id))
			.for('update');
		if (channels.length !== params.channelIds.length) {
			throw new ActionError('Satu atau lebih kanal target tidak ditemukan');
		}

		if (params.posterId) {
			const [poster] = await db
				.select({ id: posters.id })
				.from(posters)
				.where(and(eq(posters.workspaceId, context.workspaceId), eq(posters.id, params.posterId)))
				.for('update');
			if (!poster) throw new ActionError('Poster Studio tidak ditemukan');
		}

		await assertPlatformRules(db, context.workspaceId, {
			channelIds: params.channelIds,
			caption: params.caption
		});

		const [inserted] = await db
			.insert(socialPosts)
			.values({
				workspaceId: context.workspaceId,
				title: params.title,
				caption: params.caption,
				posterId: params.posterId ?? null,
				scheduledAt: params.scheduledAt ? new Date(params.scheduledAt) : null,
				status: 'draf',
				...provenance(context)
			})
			.returning({ id: socialPosts.id, version: socialPosts.version });

		await db.insert(socialPostTargets).values(
			params.channelIds.map((channelId) => ({
				workspaceId: context.workspaceId,
				postId: inserted.id,
				channelId
			}))
		);

		return {
			entityType: 'social_post',
			entityId: inserted.id,
			before: null,
			after: {
				title: params.title,
				channelCount: params.channelIds.length,
				posterId: params.posterId ?? null,
				scheduledAt: params.scheduledAt ?? null,
				status: 'draf'
			}
		};
	}
});

const socialPostUpdateDraft = define({
	type: 'social_post.update_draft',
	risk: 'R1',
	schema: z
		.object({
			postId: z.uuid(),
			title: text(120).optional(),
			caption: text(2200).optional(),
			channelIds: channelIdsSchema.optional(),
			posterId: z.uuid().nullable().optional(),
			scheduledAt: isoDatetime.nullable().optional()
		})
		.strict()
		.refine(
			(p) =>
				p.title !== undefined ||
				p.caption !== undefined ||
				p.channelIds !== undefined ||
				p.posterId !== undefined ||
				p.scheduledAt !== undefined,
			{ message: 'Tidak ada perubahan yang dikirim' }
		),
	resolveBaseTargets: (params, db) =>
		resolvePostTargets(db, params.postId, params.channelIds, params.posterId),
	describe: async (params, db) => {
		const [row] = await db
			.select({ title: socialPosts.title })
			.from(socialPosts)
			.where(eq(socialPosts.id, params.postId));
		return {
			summary: `Ubah draf posting "${params.title ?? row?.title ?? ''}"`,
			impacts: [
				'Mengubah isi draf posting dan menaikkan versi; usulan jadwal terkait menjadi basi.'
			]
		};
	},
	execute: async (db, params, context) => {
		const [existing] = await db
			.select()
			.from(socialPosts)
			.where(
				and(eq(socialPosts.workspaceId, context.workspaceId), eq(socialPosts.id, params.postId))
			)
			.for('update');
		if (!existing) throw new ActionError('Posting tidak ditemukan');
		if (existing.status !== 'draf') {
			throw new ActionError('Hanya posting berstatus Draf yang bisa diubah');
		}

		const targetChannelIds = params.channelIds
			? params.channelIds
			: (
					await db
						.select({ channelId: socialPostTargets.channelId })
						.from(socialPostTargets)
						.where(
							and(
								eq(socialPostTargets.workspaceId, context.workspaceId),
								eq(socialPostTargets.postId, params.postId)
							)
						)
						.orderBy(asc(socialPostTargets.channelId))
				).map((r) => r.channelId);

		if (targetChannelIds.length > 0) {
			const lockedChannels = await db
				.select({ id: socialChannels.id })
				.from(socialChannels)
				.where(
					and(
						eq(socialChannels.workspaceId, context.workspaceId),
						inArray(socialChannels.id, targetChannelIds)
					)
				)
				.orderBy(asc(socialChannels.id))
				.for('update');
			if (params.channelIds && lockedChannels.length !== params.channelIds.length) {
				throw new ActionError('Satu atau lebih kanal target tidak ditemukan');
			}
		}

		const nextPosterId = params.posterId !== undefined ? params.posterId : existing.posterId;
		if (nextPosterId) {
			const [poster] = await db
				.select({ id: posters.id })
				.from(posters)
				.where(and(eq(posters.workspaceId, context.workspaceId), eq(posters.id, nextPosterId)))
				.for('update');
			if (!poster) throw new ActionError('Poster Studio tidak ditemukan');
		}

		const nextTitle = params.title ?? existing.title;
		const nextCaption = params.caption ?? existing.caption;
		await assertPlatformRules(db, context.workspaceId, {
			channelIds: targetChannelIds,
			caption: nextCaption
		});
		const nextScheduledAt =
			params.scheduledAt !== undefined
				? params.scheduledAt
					? new Date(params.scheduledAt)
					: null
				: existing.scheduledAt;

		await db
			.update(socialPosts)
			.set({
				title: nextTitle,
				caption: nextCaption,
				posterId: nextPosterId,
				scheduledAt: nextScheduledAt,
				version: sql`${socialPosts.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(socialPosts.workspaceId, context.workspaceId), eq(socialPosts.id, params.postId))
			);

		if (params.channelIds) {
			await db
				.delete(socialPostTargets)
				.where(
					and(
						eq(socialPostTargets.workspaceId, context.workspaceId),
						eq(socialPostTargets.postId, params.postId)
					)
				);
			await db.insert(socialPostTargets).values(
				params.channelIds.map((channelId) => ({
					workspaceId: context.workspaceId,
					postId: params.postId,
					channelId
				}))
			);
		}

		return {
			entityType: 'social_post',
			entityId: existing.id,
			before: {
				title: existing.title,
				posterId: existing.posterId,
				scheduledAt: existing.scheduledAt?.toISOString() ?? null,
				version: existing.version
			},
			after: {
				title: nextTitle,
				posterId: nextPosterId,
				scheduledAt: nextScheduledAt?.toISOString() ?? null,
				version: existing.version + 1
			}
		};
	}
});

const socialPostSchedule = define({
	type: 'social_post.schedule',
	risk: 'R2',
	schema: z
		.object({
			postId: z.uuid(),
			scheduledAt: isoDatetime.optional()
		})
		.strict(),
	resolveBaseTargets: (params, db) => resolvePostTargets(db, params.postId),
	describe: async (params, db) => {
		const [row] = await db
			.select({ title: socialPosts.title, scheduledAt: socialPosts.scheduledAt })
			.from(socialPosts)
			.where(eq(socialPosts.id, params.postId));
		return {
			summary: `Jadwalkan posting "${row?.title ?? ''}"`,
			impacts: [
				'Menandai posting Terjadwal; worker menerbitkannya otomatis ke kanal target saat jam tayang.',
				'Mengikat isi, poster, kanal target, dan waktu tayang; tanpa persetujuan sebelum jam tayang, tidak dijadwalkan.'
			]
		};
	},
	execute: async (db, params, context) => {
		const [existing] = await db
			.select()
			.from(socialPosts)
			.where(
				and(eq(socialPosts.workspaceId, context.workspaceId), eq(socialPosts.id, params.postId))
			)
			.for('update');
		if (!existing) throw new ActionError('Posting tidak ditemukan');
		if (existing.status !== 'draf') {
			throw new ActionError('Hanya posting berstatus Draf yang bisa dijadwalkan');
		}

		const targetRows = await db
			.select({ channelId: socialPostTargets.channelId })
			.from(socialPostTargets)
			.where(
				and(
					eq(socialPostTargets.workspaceId, context.workspaceId),
					eq(socialPostTargets.postId, params.postId)
				)
			)
			.orderBy(asc(socialPostTargets.channelId));
		const channelIds = [...new Set(targetRows.map((r) => r.channelId))].sort();
		if (channelIds.length === 0) {
			throw new ActionError('Pilih minimal satu kanal target sebelum menjadwalkan');
		}

		const lockedChannels = await db
			.select({
				id: socialChannels.id,
				status: socialChannels.status,
				allowSchedulePosts: socialChannels.allowSchedulePosts,
				tokenExpiresAt: socialChannels.tokenExpiresAt
			})
			.from(socialChannels)
			.where(
				and(
					eq(socialChannels.workspaceId, context.workspaceId),
					inArray(socialChannels.id, channelIds)
				)
			)
			.orderBy(asc(socialChannels.id))
			.for('update');
		if (lockedChannels.length !== channelIds.length) {
			throw new ActionError('Satu atau lebih kanal target tidak ditemukan');
		}
		if (lockedChannels.some((channel) => channel.status !== 'aktif')) {
			throw new ActionError('Semua kanal target harus berstatus Aktif sebelum dijadwalkan');
		}
		if (
			lockedChannels.some(
				(channel) =>
					channel.tokenExpiresAt !== null && channel.tokenExpiresAt.getTime() <= Date.now()
			)
		) {
			throw new ActionError(
				'Token OAuth kanal target sudah kedaluwarsa; sambungkan ulang di Koneksi'
			);
		}
		if (lockedChannels.some((channel) => !channel.allowSchedulePosts)) {
			throw new ActionError('Salah satu kanal target menonaktifkan penjadwalan posting');
		}

		if (existing.posterId) {
			const [poster] = await db
				.select({ id: posters.id, status: posters.status })
				.from(posters)
				.where(and(eq(posters.workspaceId, context.workspaceId), eq(posters.id, existing.posterId)))
				.for('update');
			if (!poster || poster.status !== 'disetujui') {
				throw new ActionError(
					'Poster Studio yang dilampirkan harus berstatus Disetujui sebelum dijadwalkan'
				);
			}
		}

		await assertPlatformRules(db, context.workspaceId, {
			channelIds,
			caption: existing.caption,
			posterId: existing.posterId,
			checkImage: true
		});

		const effectiveIso = params.scheduledAt ?? existing.scheduledAt?.toISOString() ?? null;
		if (!effectiveIso) {
			throw new ActionError('Tentukan tanggal dan jam tayang sebelum menjadwalkan');
		}
		const timeCheck = await db.execute<{ future: boolean }>(
			sql`SELECT (${effectiveIso}::timestamptz > now()) AS future`
		);
		if (!timeCheck.rows[0]?.future) {
			throw new ActionError('Jadwal tayang sudah terlewat; pilih waktu di masa depan');
		}

		await db
			.update(socialPosts)
			.set({
				status: 'terjadwal',
				scheduledAt: new Date(effectiveIso),
				approvedBy: context.actor.type === 'user' ? context.actor.id : null,
				approvedAt: sql`now()`,
				version: sql`${socialPosts.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(socialPosts.workspaceId, context.workspaceId), eq(socialPosts.id, params.postId))
			);

		return {
			entityType: 'social_post',
			entityId: existing.id,
			before: {
				status: existing.status,
				scheduledAt: existing.scheduledAt?.toISOString() ?? null,
				version: existing.version
			},
			after: {
				status: 'terjadwal',
				scheduledAt: effectiveIso,
				version: existing.version + 1
			}
		};
	}
});

const socialPostCancel = define({
	type: 'social_post.cancel',
	risk: 'R2',
	resolveRisk: async (params, db) => {
		const [row] = await db
			.select({ status: socialPosts.status })
			.from(socialPosts)
			.where(eq(socialPosts.id, params.postId));
		return row?.status === 'draf' ? 'R1' : 'R2';
	},
	schema: z.object({ postId: z.uuid() }).strict(),
	baseTargets: (params) => [{ table: 'social_posts', id: params.postId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ title: socialPosts.title, status: socialPosts.status })
			.from(socialPosts)
			.where(eq(socialPosts.id, params.postId));
		return {
			summary: `Batalkan posting "${row?.title ?? ''}"`,
			impacts:
				row?.status === 'terjadwal'
					? ['Membatalkan jadwal posting yang sudah disetujui sebelum tayang.']
					: ['Menandai draf posting sebagai Dibatalkan.']
		};
	},
	execute: async (db, params, context) => {
		const [existing] = await db
			.select()
			.from(socialPosts)
			.where(
				and(eq(socialPosts.workspaceId, context.workspaceId), eq(socialPosts.id, params.postId))
			)
			.for('update');
		if (!existing) throw new ActionError('Posting tidak ditemukan');
		if (existing.status !== 'draf' && existing.status !== 'terjadwal') {
			throw new ActionError('Hanya posting Draf atau Terjadwal yang bisa dibatalkan');
		}

		await db
			.update(socialPosts)
			.set({
				status: 'dibatalkan',
				version: sql`${socialPosts.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(socialPosts.workspaceId, context.workspaceId), eq(socialPosts.id, params.postId))
			);

		return {
			entityType: 'social_post',
			entityId: existing.id,
			before: { status: existing.status, version: existing.version },
			after: { status: 'dibatalkan', version: existing.version + 1 }
		};
	}
});

const socialPostPublish = define({
	type: 'social_post.publish',
	risk: 'R2',
	schema: z
		.object({
			postId: z.uuid(),
			imageUrl: z.url().max(1000).optional()
		})
		.strict(),
	baseTargets: (params) => [{ table: 'social_posts', id: params.postId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ title: socialPosts.title })
			.from(socialPosts)
			.where(eq(socialPosts.id, params.postId));
		return {
			summary: `Terbitkan posting "${row?.title ?? ''}" ke media sosial sekarang`,
			impacts: [
				'Mengirim posting keluar secara nyata ke kanal yang dipilih (IG/FB via Composio, Threads/TikTok via Zernio).',
				'Setelah disetujui, posting langsung tayang ke publik. Kanal yang sudah terbit tidak diterbitkan ulang.'
			]
		};
	},
	execute: async (db, params, context) => {
		const outcome = await publishSocialPost(db, {
			workspaceId: context.workspaceId,
			postId: params.postId,
			imageUrl: params.imageUrl
		});
		return {
			entityType: 'social_post',
			entityId: params.postId,
			before: { status: outcome.previousStatus, version: outcome.previousVersion },
			after: { status: outcome.status, results: outcome.results, version: outcome.nextVersion }
		};
	}
});

const socialPostUnpublish = define({
	type: 'social_post.unpublish',
	risk: 'R2',
	schema: z.object({ postId: z.uuid(), channelId: z.uuid() }).strict(),
	baseTargets: (params) => [
		{ table: 'social_posts', id: params.postId },
		{ table: 'social_channels', id: params.channelId }
	],
	describe: async (params, db) => {
		const [post] = await db
			.select({ title: socialPosts.title })
			.from(socialPosts)
			.where(eq(socialPosts.id, params.postId));
		const [channel] = await db
			.select({ platform: socialChannels.platform, displayName: socialChannels.displayName })
			.from(socialChannels)
			.where(eq(socialChannels.id, params.channelId));
		const platform = channel?.platform as SocialPlatform | undefined;
		return {
			summary: `Tarik posting "${post?.title ?? ''}" dari ${channel?.displayName ?? 'kanal'}`,
			impacts: [
				'Menghapus posting dari platform secara nyata; tidak bisa dibatalkan.',
				...(platform && platformUnpublishLimits[platform]
					? [platformUnpublishLimits[platform]]
					: [])
			]
		};
	},
	execute: async (db, params, context) => {
		const [post] = await db
			.select()
			.from(socialPosts)
			.where(
				and(eq(socialPosts.workspaceId, context.workspaceId), eq(socialPosts.id, params.postId))
			)
			.for('update');
		if (!post) throw new ActionError('Posting tidak ditemukan');
		const [target] = await db
			.select()
			.from(socialPostTargets)
			.where(
				and(
					eq(socialPostTargets.workspaceId, context.workspaceId),
					eq(socialPostTargets.postId, params.postId),
					eq(socialPostTargets.channelId, params.channelId)
				)
			)
			.for('update');
		if (!target || target.status !== 'terbit') {
			throw new ActionError('Posting ini belum terbit di kanal tersebut');
		}
		const [channel] = await db
			.select()
			.from(socialChannels)
			.where(
				and(
					eq(socialChannels.workspaceId, context.workspaceId),
					eq(socialChannels.id, params.channelId)
				)
			);
		if (!channel) throw new ActionError('Kanal tidak ditemukan');

		await unpublishFromPlatform(config.oauthEnv, {
			workspaceId: context.workspaceId,
			platform: channel.platform as SocialPlatform,
			accountId: channel.externalAccountId as string,
			pageId: channel.externalPageId,
			externalId: target.externalId,
			providerPostId: target.providerPostId
		});

		await db
			.update(socialPostTargets)
			.set({ status: 'ditarik', errorReason: null })
			.where(
				and(
					eq(socialPostTargets.workspaceId, context.workspaceId),
					eq(socialPostTargets.postId, params.postId),
					eq(socialPostTargets.channelId, params.channelId)
				)
			);
		const [stillLive] = await db
			.select({ channelId: socialPostTargets.channelId })
			.from(socialPostTargets)
			.where(
				and(
					eq(socialPostTargets.workspaceId, context.workspaceId),
					eq(socialPostTargets.postId, params.postId),
					eq(socialPostTargets.status, 'terbit')
				)
			)
			.limit(1);
		const nextStatus = stillLive ? post.status : 'dibatalkan';
		await db
			.update(socialPosts)
			.set({
				status: nextStatus,
				version: sql`${socialPosts.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(socialPosts.workspaceId, context.workspaceId), eq(socialPosts.id, params.postId))
			);

		return {
			entityType: 'social_post',
			entityId: post.id,
			before: { status: post.status, targetStatus: 'terbit', version: post.version },
			after: {
				status: nextStatus,
				targetStatus: 'ditarik',
				channelId: params.channelId,
				platform: channel.platform,
				version: post.version + 1
			}
		};
	}
});

const socialChannelRemove = define({
	type: 'social_channel.remove',
	risk: 'R2',
	schema: z.object({ channelId: z.uuid() }).strict(),
	baseTargets: (params) => [{ table: 'social_channels', id: params.channelId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ displayName: socialChannels.displayName, platform: socialChannels.platform })
			.from(socialChannels)
			.where(eq(socialChannels.id, params.channelId));
		const platform = row ? socialPlatformLabels[row.platform as SocialPlatform] : '';
		return {
			summary: `Hapus kanal ${platform} ${row?.displayName ?? ''}`.trim(),
			impacts: [
				'Kanal dan token OAuth-nya dihapus dari Nacel; kanal bisa disambung ulang dari awal.',
				'Riwayat target posting dan insight kanal ini ikut hilang dari Nacel. Posting yang sudah tayang di platform tidak terhapus.',
				'Ditolak bila masih ada posting terjadwal atau sedang diterbitkan ke kanal ini.',
				'Akun tetap tersambung di Zernio atau Composio sampai diputus di sana.'
			]
		};
	},
	execute: async (db, params, context) => {
		const [existing] = await db
			.select()
			.from(socialChannels)
			.where(
				and(
					eq(socialChannels.workspaceId, context.workspaceId),
					eq(socialChannels.id, params.channelId)
				)
			)
			.for('update');
		if (!existing) throw new ActionError('Kanal tidak ditemukan');

		const [blocking] = await db
			.select({ title: socialPosts.title, status: socialPosts.status })
			.from(socialPostTargets)
			.innerJoin(
				socialPosts,
				and(
					eq(socialPosts.workspaceId, socialPostTargets.workspaceId),
					eq(socialPosts.id, socialPostTargets.postId)
				)
			)
			.where(
				and(
					eq(socialPostTargets.workspaceId, context.workspaceId),
					eq(socialPostTargets.channelId, params.channelId),
					inArray(socialPosts.status, ['terjadwal', 'menerbitkan'])
				)
			)
			.limit(1);
		if (blocking) {
			throw new ActionError(
				`Kanal masih dipakai posting ${blocking.status} "${blocking.title}"; batalkan atau tunggu terbit dulu`
			);
		}

		const removedTargets = await db
			.delete(socialPostTargets)
			.where(
				and(
					eq(socialPostTargets.workspaceId, context.workspaceId),
					eq(socialPostTargets.channelId, params.channelId)
				)
			)
			.returning({ status: socialPostTargets.status });
		await db
			.delete(socialOauthStates)
			.where(
				and(
					eq(socialOauthStates.workspaceId, context.workspaceId),
					eq(socialOauthStates.channelId, params.channelId)
				)
			);
		await deleteSecret(db, {
			workspaceId: context.workspaceId,
			kind: medsosOAuthSecretKind(params.channelId)
		});
		await db
			.delete(socialChannels)
			.where(
				and(
					eq(socialChannels.workspaceId, context.workspaceId),
					eq(socialChannels.id, params.channelId)
				)
			);

		const published = removedTargets.filter((target) => target.status === 'terbit').length;
		return {
			entityType: 'social_channel',
			entityId: existing.id,
			before: {
				platform: existing.platform,
				displayName: existing.displayName,
				handle: existing.handle,
				status: existing.status,
				oauthScopes: existing.oauthScopes,
				version: existing.version,
				removedTargets: removedTargets.length,
				publishedTargets: published
			},
			after: { removed: true }
		};
	}
});

export const medsosActions: ActionDefinition[] = [
	socialChannelCreate,
	socialChannelConnectOAuth,
	socialChannelSelectPage,
	socialChannelSetStatus,
	socialChannelUpdateMonitoring,
	socialChannelRemove,
	socialPostCreateDraft,
	socialPostUpdateDraft,
	socialPostSchedule,
	socialPostCancel,
	socialPostPublish,
	socialPostUnpublish
];
