import { and, asc, desc, eq, ilike, inArray, isNull, like, or, sql } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import {
	posters,
	socialChannels,
	socialCompanionTokens,
	socialPosts,
	socialPostTargets,
	workspaceSecrets
} from '../db/schema.js';
import {
	medsosBrowserSecretKind,
	type BrowserObservationSnapshot,
	type SocialConnectionMode
} from '../../medsos/browser.js';
import {
	medsosOAuthSecretKind,
	type SocialChannelStatus,
	type SocialOAuthPage,
	type SocialPlatform,
	type SocialPostStatus
} from '../../medsos/posts.js';

export const MEDSOS_POSTS_LIMIT = 200;

const escapeLike = (value: string) => value.replace(/[\\%_]/g, '\\$&');

export type SocialChannelSummary = {
	id: string;
	platform: SocialPlatform;
	displayName: string;
	handle: string;
	pageName: string | null;
	status: SocialChannelStatus;
	note: string | null;
	externalAccountId: string | null;
	externalPageId: string | null;
	availablePages: SocialOAuthPage[];
	tokenExpiresAt: Date | null;
	oauthConnectedAt: Date | null;
	oauthScopes: string | null;
	hasOAuthToken: boolean;
	connectionMode: SocialConnectionMode;
	hasBrowserSession: boolean;
	hasCompanionToken: boolean;
	companionLastSeenAt: Date | null;
	companionStatusReason: string | null;
	browserCheckpointReason: string | null;
	browserLastSyncAt: Date | null;
	browserDailyCount: number;
	browserSnapshot: BrowserObservationSnapshot | null;
	monitorComments: boolean;
	monitorMentions: boolean;
	monitorWeeklyInsights: boolean;
	allowSchedulePosts: boolean;
	version: number;
	updatedAt: Date;
};

export type SocialPostTargetChannel = {
	id: string;
	platform: SocialPlatform;
	displayName: string;
	handle: string;
	status: SocialChannelStatus;
};

export type SocialPostSummary = {
	id: string;
	title: string;
	caption: string;
	posterId: string | null;
	posterTitle: string | null;
	posterStatus: string | null;
	posterRenderFileId: string | null;
	scheduledAt: Date | null;
	status: SocialPostStatus;
	errorReason: string | null;
	approvedBy: string | null;
	approvedAt: Date | null;
	version: number;
	createdAt: Date;
	updatedAt: Date;
	channels: SocialPostTargetChannel[];
};

export async function listSocialChannels(
	db: Database,
	filters: { platform?: SocialPlatform; status?: SocialChannelStatus } = {}
): Promise<SocialChannelSummary[]> {
	const conditions = [];
	if (filters.platform) conditions.push(eq(socialChannels.platform, filters.platform));
	if (filters.status) conditions.push(eq(socialChannels.status, filters.status));

	const [rows, secretKinds, companionRows] = await Promise.all([
		db
			.select({
				id: socialChannels.id,
				platform: socialChannels.platform,
				displayName: socialChannels.displayName,
				handle: socialChannels.handle,
				pageName: socialChannels.pageName,
				status: socialChannels.status,
				note: socialChannels.note,
				externalAccountId: socialChannels.externalAccountId,
				externalPageId: socialChannels.externalPageId,
				availablePages: socialChannels.availablePages,
				tokenExpiresAt: socialChannels.tokenExpiresAt,
				oauthConnectedAt: socialChannels.oauthConnectedAt,
				oauthScopes: socialChannels.oauthScopes,
				connectionMode: socialChannels.connectionMode,
				companionLastSeenAt: socialChannels.companionLastSeenAt,
				companionStatusReason: socialChannels.companionStatusReason,
				browserCheckpointReason: socialChannels.browserCheckpointReason,
				browserLastSyncAt: socialChannels.browserLastSyncAt,
				browserDailyCount: socialChannels.browserDailyCount,
				browserSnapshot: socialChannels.browserSnapshot,
				monitorComments: socialChannels.monitorComments,
				monitorMentions: socialChannels.monitorMentions,
				monitorWeeklyInsights: socialChannels.monitorWeeklyInsights,
				allowSchedulePosts: socialChannels.allowSchedulePosts,
				version: socialChannels.version,
				updatedAt: socialChannels.updatedAt
			})
			.from(socialChannels)
			.where(conditions.length > 0 ? and(...conditions) : undefined)
			.orderBy(asc(socialChannels.createdAt), asc(socialChannels.displayName)),
		db
			.select({ kind: workspaceSecrets.kind })
			.from(workspaceSecrets)
			.where(
				or(
					like(workspaceSecrets.kind, 'medsos_oauth:%'),
					like(workspaceSecrets.kind, 'medsos_browser:%')
				)
			),
		db
			.select({ channelId: socialCompanionTokens.channelId })
			.from(socialCompanionTokens)
			.where(isNull(socialCompanionTokens.revokedAt))
	]);

	const storedKinds = new Set(secretKinds.map((row) => row.kind));
	const companionChannels = new Set(companionRows.map((row) => row.channelId));

	return rows.map((row) => ({
		...row,
		platform: row.platform as SocialPlatform,
		status: row.status as SocialChannelStatus,
		connectionMode: row.connectionMode as SocialConnectionMode,
		availablePages: Array.isArray(row.availablePages) ? row.availablePages : [],
		hasOAuthToken: storedKinds.has(medsosOAuthSecretKind(row.id)),
		hasBrowserSession: storedKinds.has(medsosBrowserSecretKind(row.id)),
		hasCompanionToken: companionChannels.has(row.id),
		browserSnapshot: (row.browserSnapshot as BrowserObservationSnapshot | null) ?? null
	}));
}

async function targetsByPost(db: Database, postIds: string[]) {
	const grouped = new Map<string, SocialPostTargetChannel[]>();
	if (postIds.length === 0) return grouped;

	const rows = await db
		.select({
			postId: socialPostTargets.postId,
			id: socialChannels.id,
			platform: socialChannels.platform,
			displayName: socialChannels.displayName,
			handle: socialChannels.handle,
			status: socialChannels.status
		})
		.from(socialPostTargets)
		.innerJoin(
			socialChannels,
			and(
				eq(socialChannels.workspaceId, socialPostTargets.workspaceId),
				eq(socialChannels.id, socialPostTargets.channelId)
			)
		)
		.where(inArray(socialPostTargets.postId, postIds))
		.orderBy(asc(socialChannels.displayName), asc(socialChannels.id));

	for (const row of rows) {
		const list = grouped.get(row.postId) ?? [];
		list.push({
			id: row.id,
			platform: row.platform as SocialPlatform,
			displayName: row.displayName,
			handle: row.handle,
			status: row.status as SocialChannelStatus
		});
		grouped.set(row.postId, list);
	}
	return grouped;
}

export type SocialPostFilters = {
	channelId?: string;
	status?: SocialPostStatus;
	query?: string;
	limit?: number;
};

export async function listSocialPosts(
	db: Database,
	filters: SocialPostFilters = {}
): Promise<SocialPostSummary[]> {
	const limit = Math.max(1, Math.min(filters.limit ?? MEDSOS_POSTS_LIMIT, MEDSOS_POSTS_LIMIT));
	const conditions = [];
	if (filters.status) conditions.push(eq(socialPosts.status, filters.status));
	if (filters.channelId) {
		const matchingIds = db
			.select({ postId: socialPostTargets.postId })
			.from(socialPostTargets)
			.where(eq(socialPostTargets.channelId, filters.channelId));
		conditions.push(inArray(socialPosts.id, matchingIds));
	}
	const term = filters.query?.trim();
	if (term) {
		const pattern = `%${escapeLike(term)}%`;
		conditions.push(or(ilike(socialPosts.title, pattern), ilike(socialPosts.caption, pattern)));
	}

	const rows = await db
		.select({
			id: socialPosts.id,
			title: socialPosts.title,
			caption: socialPosts.caption,
			posterId: socialPosts.posterId,
			posterTitle: posters.title,
			posterStatus: posters.status,
			posterRenderFileId: posters.renderFileId,
			scheduledAt: socialPosts.scheduledAt,
			status: socialPosts.status,
			errorReason: socialPosts.errorReason,
			approvedBy: socialPosts.approvedBy,
			approvedAt: socialPosts.approvedAt,
			version: socialPosts.version,
			createdAt: socialPosts.createdAt,
			updatedAt: socialPosts.updatedAt
		})
		.from(socialPosts)
		.leftJoin(
			posters,
			and(eq(posters.workspaceId, socialPosts.workspaceId), eq(posters.id, socialPosts.posterId))
		)
		.where(conditions.length > 0 ? and(...conditions) : undefined)
		.orderBy(
			desc(sql`COALESCE(${socialPosts.scheduledAt}, ${socialPosts.createdAt})`),
			desc(socialPosts.createdAt)
		)
		.limit(limit);

	const grouped = await targetsByPost(
		db,
		rows.map((r) => r.id)
	);

	return rows.map((row) => ({
		...row,
		status: row.status as SocialPostStatus,
		channels: grouped.get(row.id) ?? []
	}));
}

export async function getSocialPost(
	db: Database,
	postId: string
): Promise<SocialPostSummary | null> {
	const [row] = await db
		.select({
			id: socialPosts.id,
			title: socialPosts.title,
			caption: socialPosts.caption,
			posterId: socialPosts.posterId,
			posterTitle: posters.title,
			posterStatus: posters.status,
			posterRenderFileId: posters.renderFileId,
			scheduledAt: socialPosts.scheduledAt,
			status: socialPosts.status,
			errorReason: socialPosts.errorReason,
			approvedBy: socialPosts.approvedBy,
			approvedAt: socialPosts.approvedAt,
			version: socialPosts.version,
			createdAt: socialPosts.createdAt,
			updatedAt: socialPosts.updatedAt
		})
		.from(socialPosts)
		.leftJoin(
			posters,
			and(eq(posters.workspaceId, socialPosts.workspaceId), eq(posters.id, socialPosts.posterId))
		)
		.where(eq(socialPosts.id, postId));

	if (!row) return null;
	const grouped = await targetsByPost(db, [row.id]);
	return {
		...row,
		status: row.status as SocialPostStatus,
		channels: grouped.get(row.id) ?? []
	};
}

export async function listSelectablePosters(db: Database) {
	return db
		.select({
			id: posters.id,
			title: posters.title,
			status: posters.status,
			renderFileId: posters.renderFileId,
			version: posters.version
		})
		.from(posters)
		.where(inArray(posters.status, ['disetujui', 'siap']))
		.orderBy(desc(sql`(${posters.status} = 'disetujui')`), desc(posters.updatedAt));
}
