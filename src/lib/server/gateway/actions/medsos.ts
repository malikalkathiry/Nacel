import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	browserObservationSchema,
	medsosBrowserSecretKind,
	type SocialConnectionMode
} from '../../../medsos/browser.js';
import {
	channelMonitoringCapabilities,
	medsosOAuthSecretKind,
	requiresPageSelection,
	socialChannelSettableStatuses,
	socialChannelStatusLabels,
	socialOAuthPlatforms,
	socialPlatformLabels,
	socialPlatforms,
	type SocialChannelStatus,
	type SocialPlatform
} from '../../../medsos/posts.js';
import { config } from '../../config.js';
import type { Database } from '../../db/context.js';
import {
	posters,
	socialBrowserConnectCodes,
	socialChannels,
	socialCompanionTokens,
	socialPosts,
	socialPostTargets
} from '../../db/schema.js';
import { executeComposioTool } from '../../medsos/managed-oauth.js';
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
				? ['Kanal berstatus Pilih Page sampai halaman bisnis dipilih; tanpa token OAuth nyata.']
				: ['Kanal siap ditautkan ke jadwal posting internal; tanpa token OAuth nyata.']
		};
	},
	execute: async (db, params, context) => {
		const needsPage = requiresPageSelection(params.platform) && !params.pageName;
		const status = needsPage ? 'pilih_halaman' : 'aktif';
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
		if (existing.connectionMode === 'browser_eksperimen' && params.status === 'aktif') {
			const [hasSession, activeCompanions] = await Promise.all([
				hasSecret(db, {
					workspaceId: context.workspaceId,
					kind: medsosBrowserSecretKind(existing.id)
				}),
				db
					.select({ id: socialCompanionTokens.id })
					.from(socialCompanionTokens)
					.where(
						and(
							eq(socialCompanionTokens.workspaceId, context.workspaceId),
							eq(socialCompanionTokens.channelId, existing.id),
							isNull(socialCompanionTokens.revokedAt)
						)
					)
					.limit(1)
			]);
			if (!hasSession && activeCompanions.length === 0) {
				throw new ActionError(
					'Sesi browser atau pendamping lokal belum tersambung; sambungkan lewat komputermu terlebih dahulu'
				);
			}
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

		const [hasOAuthToken, hasBrowserSession, activeCompanions] = await Promise.all([
			hasSecret(db, {
				workspaceId: context.workspaceId,
				kind: medsosOAuthSecretKind(existing.id)
			}),
			hasSecret(db, {
				workspaceId: context.workspaceId,
				kind: medsosBrowserSecretKind(existing.id)
			}),
			db
				.select({ id: socialCompanionTokens.id })
				.from(socialCompanionTokens)
				.where(
					and(
						eq(socialCompanionTokens.workspaceId, context.workspaceId),
						eq(socialCompanionTokens.channelId, existing.id),
						isNull(socialCompanionTokens.revokedAt)
					)
				)
				.limit(1)
		]);
		const caps = channelMonitoringCapabilities({
			platform: existing.platform as SocialPlatform,
			status: existing.status as SocialChannelStatus,
			connectionMode: existing.connectionMode as SocialConnectionMode,
			hasOAuthToken,
			hasBrowserSession,
			hasCompanionToken: activeCompanions.length > 0,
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
				'Menandai posting Terjadwal pada jadwal internal (tanpa posting keluar nyata pada MVP).',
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

const socialChannelStartBrowser = define({
	type: 'social_channel.start_browser',
	risk: 'R1',
	userOnly: true,
	schema: z
		.object({
			platform: z.enum(socialOAuthPlatforms),
			handle: text(120),
			displayName: optionalText(80),
			channelId: z.uuid().optional()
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
	describe: (params) => ({
		summary: `Siapkan sambungan browser eksperimen ${socialPlatformLabels[params.platform]} (${params.handle})`,
		impacts: [
			'Menyiapkan kanal mode eksperimen browser dan kode unggah sekali pakai; akun dapat dibatasi platform.',
			'Kata sandi tidak disimpan di Nacel; hanya cookie sesi domain platform yang dienkripsi.'
		]
	}),
	execute: async (db, params, context) => {
		const normalizedHandle = params.handle.trim();
		const displayName = (params.displayName ?? normalizedHandle).trim().slice(0, 80);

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
							sql`lower(btrim(${socialChannels.handle})) = lower(btrim(${normalizedHandle}))`
						)
					)
					.for('update');

		if (params.channelId && !existing) {
			throw new ActionError('Kanal tidak ditemukan');
		}
		if (existing) {
			if (existing.connectionMode !== 'browser_eksperimen') {
				throw new ActionError('Handle ini memakai mode OAuth resmi, bukan mode eksperimen browser');
			}
			if (existing.platform !== params.platform) {
				throw new ActionError('Platform kanal tidak sesuai');
			}
			const nextStatus = existing.status === 'aktif' ? 'aktif' : 'perlu_sambung_ulang';
			await db
				.update(socialChannels)
				.set({
					displayName,
					handle: normalizedHandle,
					status: nextStatus,
					version: sql`${socialChannels.version} + 1`,
					updatedAt: sql`now()`
				})
				.where(
					and(
						eq(socialChannels.workspaceId, context.workspaceId),
						eq(socialChannels.id, existing.id)
					)
				);
			return {
				entityType: 'social_channel',
				entityId: existing.id,
				before: {
					status: existing.status,
					handle: existing.handle,
					connectionMode: existing.connectionMode,
					version: existing.version
				},
				after: {
					status: nextStatus,
					handle: normalizedHandle,
					connectionMode: 'browser_eksperimen',
					version: existing.version + 1
				}
			};
		}

		const inserted = await db
			.insert(socialChannels)
			.values({
				workspaceId: context.workspaceId,
				platform: params.platform,
				displayName,
				handle: normalizedHandle,
				pageName: null,
				status: 'perlu_sambung_ulang',
				connectionMode: 'browser_eksperimen',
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
				displayName,
				handle: normalizedHandle,
				status: 'perlu_sambung_ulang',
				connectionMode: 'browser_eksperimen'
			}
		};
	}
});

const socialChannelCompleteBrowserConnect = define({
	type: 'social_channel.complete_browser_connect',
	risk: 'R1',
	userOnly: true,
	schema: z
		.object({
			channelId: z.uuid(),
			cookieCount: z.number().int().min(1).max(100)
		})
		.strict(),
	baseTargets: (params) => [{ table: 'social_channels', id: params.channelId }],
	describe: (params) => ({
		summary: `Aktifkan sesi browser eksperimen (${params.cookieCount} cookie tersimpan)`,
		impacts: ['Menandai kanal Aktif memakai sesi browser terenkripsi dari komputer operator.']
	}),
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
		if (existing.connectionMode !== 'browser_eksperimen') {
			throw new ActionError('Kanal bukan mode eksperimen browser');
		}

		await db
			.update(socialChannels)
			.set({
				status: 'aktif',
				browserCheckpointReason: null,
				note: null,
				version: sql`${socialChannels.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(socialChannels.workspaceId, context.workspaceId), eq(socialChannels.id, existing.id))
			);

		return {
			entityType: 'social_channel',
			entityId: existing.id,
			before: { status: existing.status, version: existing.version },
			after: { status: 'aktif', cookieCount: params.cookieCount, version: existing.version + 1 }
		};
	}
});

const socialChannelCompleteCompanionPairing = define({
	type: 'social_channel.complete_companion_pairing',
	risk: 'R1',
	userOnly: true,
	schema: z
		.object({
			channelId: z.uuid(),
			tokenId: z.uuid(),
			tokenPrefix: text(20)
		})
		.strict(),
	baseTargets: (params) => [{ table: 'social_channels', id: params.channelId }],
	describe: (params) => ({
		summary: `Aktifkan pendamping lokal (${params.tokenPrefix})`,
		impacts: ['Menandai kanal Aktif memakai pendamping browser lokal di komputer operator.']
	}),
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
		if (existing.connectionMode !== 'browser_eksperimen') {
			throw new ActionError('Kanal bukan mode eksperimen browser');
		}

		await db
			.update(socialChannels)
			.set({
				status: 'aktif',
				browserCheckpointReason: null,
				companionStatusReason: null,
				companionLastSeenAt: sql`now()`,
				note: null,
				version: sql`${socialChannels.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(socialChannels.workspaceId, context.workspaceId), eq(socialChannels.id, existing.id))
			);

		return {
			entityType: 'social_channel',
			entityId: existing.id,
			before: { status: existing.status, version: existing.version },
			after: {
				status: 'aktif',
				tokenId: params.tokenId,
				tokenPrefix: params.tokenPrefix,
				version: existing.version + 1
			}
		};
	}
});

const socialChannelDisconnectBrowser = define({
	type: 'social_channel.disconnect_browser',
	risk: 'R1',
	userOnly: true,
	schema: z.object({ channelId: z.uuid() }).strict(),
	baseTargets: (params) => [{ table: 'social_channels', id: params.channelId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ displayName: socialChannels.displayName })
			.from(socialChannels)
			.where(eq(socialChannels.id, params.channelId));
		return {
			summary: `Putuskan sesi browser eksperimen ${row?.displayName ?? ''}`,
			impacts: ['Menghapus cookie sesi terenkripsi dari brankas dan menonaktifkan pantauan kanal.']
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
		if (existing.connectionMode !== 'browser_eksperimen') {
			throw new ActionError('Kanal bukan mode eksperimen browser');
		}

		await deleteSecret(db, {
			workspaceId: context.workspaceId,
			kind: medsosBrowserSecretKind(existing.id)
		});
		await db
			.update(socialCompanionTokens)
			.set({ revokedAt: sql`now()` })
			.where(
				and(
					eq(socialCompanionTokens.workspaceId, context.workspaceId),
					eq(socialCompanionTokens.channelId, existing.id),
					isNull(socialCompanionTokens.revokedAt)
				)
			);
		await db
			.delete(socialBrowserConnectCodes)
			.where(
				and(
					eq(socialBrowserConnectCodes.workspaceId, context.workspaceId),
					eq(socialBrowserConnectCodes.channelId, existing.id)
				)
			);

		await db
			.update(socialChannels)
			.set({
				status: 'nonaktif',
				monitorComments: false,
				monitorMentions: false,
				monitorWeeklyInsights: false,
				browserCheckpointReason: null,
				companionStatusReason: null,
				companionLastSeenAt: null,
				browserSnapshot: null,
				note: 'Sesi browser dan pendamping eksperimen diputuskan.',
				version: sql`${socialChannels.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(socialChannels.workspaceId, context.workspaceId), eq(socialChannels.id, existing.id))
			);

		return {
			entityType: 'social_channel',
			entityId: existing.id,
			before: { status: existing.status, version: existing.version },
			after: { status: 'nonaktif', disconnected: true, version: existing.version + 1 }
		};
	}
});

const socialChannelRecordBrowserSync = define({
	type: 'social_channel.record_browser_sync',
	risk: 'R1',
	allowSystem: true,
	schema: z
		.object({
			channelId: z.uuid(),
			status: z.enum(['aktif', 'perlu_verifikasi', 'perlu_sambung_ulang']),
			checkpointReason: z.string().trim().max(300).nullable().optional(),
			snapshot: browserObservationSchema.nullable().optional(),
			syncDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
		})
		.strict(),
	baseTargets: (params) => [{ table: 'social_channels', id: params.channelId }],
	describe: (params) => ({
		summary: `Catat hasil pembacaan browser eksperimen (${params.status})`,
		impacts: ['Memperbarui status kanal, hitungan harian, dan cuplikan bacaan non-posting.']
	}),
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
		if (existing.connectionMode !== 'browser_eksperimen') {
			throw new ActionError('Kanal bukan mode eksperimen browser');
		}

		const nextCount =
			existing.browserDailyDate === params.syncDate ? existing.browserDailyCount + 1 : 1;

		await db
			.update(socialChannels)
			.set({
				status: params.status,
				browserCheckpointReason:
					params.status === 'aktif' ? null : (params.checkpointReason ?? null),
				browserLastSyncAt: sql`now()`,
				browserDailyDate: params.syncDate,
				browserDailyCount: nextCount,
				...(params.snapshot !== undefined ? { browserSnapshot: params.snapshot } : {}),
				version: sql`${socialChannels.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(socialChannels.workspaceId, context.workspaceId), eq(socialChannels.id, existing.id))
			);

		return {
			entityType: 'social_channel',
			entityId: existing.id,
			before: {
				status: existing.status,
				browserDailyCount: existing.browserDailyCount,
				version: existing.version
			},
			after: {
				status: params.status,
				browserDailyCount: nextCount,
				hasSnapshot: Boolean(params.snapshot),
				version: existing.version + 1
			}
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
				'Setelah disetujui, posting langsung tayang ke publik.'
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
		if (existing.status !== 'draf' && existing.status !== 'terjadwal') {
			throw new ActionError('Hanya posting Draf atau Terjadwal yang bisa diterbitkan');
		}

		const targetRows = await db
			.select({ channelId: socialPostTargets.channelId })
			.from(socialPostTargets)
			.where(
				and(
					eq(socialPostTargets.workspaceId, context.workspaceId),
					eq(socialPostTargets.postId, params.postId)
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
				and(
					eq(socialChannels.workspaceId, context.workspaceId),
					inArray(socialChannels.id, channelIds)
				)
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
					slug: params.imageUrl ? 'FACEBOOK_CREATE_PHOTO_POST' : 'FACEBOOK_CREATE_POST',
					userId: context.workspaceId,
					arguments: params.imageUrl
						? { page_id: accountId, message: existing.caption, url: params.imageUrl }
						: { page_id: accountId, message: existing.caption }
				});
				if (!res.ok) {
					throw new ActionError(res.error ?? `Gagal terbit ke Facebook (${ch.displayName})`);
				}
				results.push({ channelId: ch.id, platform: ch.platform });
			} else if (ch.platform === 'instagram') {
				if (!composioKey) throw new ActionError('COMPOSIO_API_KEY belum dikonfigurasi');
				if (!params.imageUrl) {
					throw new ActionError(
						'Instagram mewajibkan imageUrl gambar/poster publik untuk diterbitkan'
					);
				}
				const container = await executeComposioTool(composioKey, {
					slug: 'INSTAGRAM_CREATE_MEDIA_CONTAINER',
					userId: context.workspaceId,
					arguments: {
						ig_user_id: accountId,
						image_url: params.imageUrl,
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
					userId: context.workspaceId,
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
						...(params.imageUrl ? { mediaItems: [{ type: 'image', url: params.imageUrl }] } : {}),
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
				version: sql`${socialPosts.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(socialPosts.workspaceId, context.workspaceId), eq(socialPosts.id, existing.id))
			);

		return {
			entityType: 'social_post',
			entityId: existing.id,
			before: { status: existing.status, version: existing.version },
			after: { status: 'terbit', results, version: existing.version + 1 }
		};
	}
});

export const medsosActions: ActionDefinition[] = [
	socialChannelCreate,
	socialChannelConnectOAuth,
	socialChannelStartBrowser,
	socialChannelCompleteBrowserConnect,
	socialChannelCompleteCompanionPairing,
	socialChannelDisconnectBrowser,
	socialChannelRecordBrowserSync,
	socialChannelSelectPage,
	socialChannelSetStatus,
	socialChannelUpdateMonitoring,
	socialPostCreateDraft,
	socialPostUpdateDraft,
	socialPostSchedule,
	socialPostCancel,
	socialPostPublish
];
