import { fail } from '@sveltejs/kit';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	parseDatetimeLocal,
	socialPostStatuses,
	weekDays,
	weekStartMonday,
	type SocialPostStatus
} from '#lib/medsos/posts.js';
import { config } from '#lib/server/config.js';
import { posters } from '#lib/server/db/schema.js';
import { formParams, handleUserForm } from '#lib/server/gateway/form.js';
import { findAction } from '#lib/server/gateway/registry.js';
import { storePosterUpload } from '#lib/server/studio/submit.js';
import { readSocialEngagement } from '#lib/server/medsos/insights.js';
import { expireExpiredOAuthChannels, listOAuthProviderStatuses } from '#lib/server/medsos/oauth.js';
import {
	listSelectablePosters,
	listSocialChannels,
	listSocialPosts,
	MEDSOS_POSTS_LIMIT
} from '#lib/server/medsos/read.js';
import { workspaceTimezone, workspaceToday } from '#lib/server/shift/read.js';
import { datePattern, isRealDate, shiftDate } from '#lib/shift/times.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const today = await locals.withWorkspace(workspaceToday);
	const rawView = url.searchParams.get('tampilan') ?? 'daftar';
	const view: 'daftar' | 'minggu' = rawView === 'minggu' ? 'minggu' : 'daftar';

	const rawWeek = url.searchParams.get('minggu')?.trim() ?? '';
	const weekAnchor = datePattern.test(rawWeek) && isRealDate(rawWeek) ? rawWeek : today;
	const weekStart = weekStartMonday(weekAnchor);

	const rawChannel = url.searchParams.get('kanal')?.trim() ?? '';
	const parsedChannel = z.uuid().safeParse(rawChannel);
	const channelId = parsedChannel.success ? parsedChannel.data : '';

	const rawStatus = url.searchParams.get('status')?.trim() ?? 'semua';
	const status = (socialPostStatuses as readonly string[]).includes(rawStatus)
		? (rawStatus as SocialPostStatus)
		: 'semua';

	const query = url.searchParams.get('q')?.trim().slice(0, 80) ?? '';

	const [channels, posts, posters, engagementWeek, engagementMonth] = await Promise.all([
		locals.withWorkspace(async (db) => {
			await expireExpiredOAuthChannels(db);
			return listSocialChannels(db);
		}),
		locals.withWorkspace((db) =>
			listSocialPosts(db, {
				channelId: channelId || undefined,
				status: status === 'semua' ? undefined : status,
				query: query || undefined
			})
		),
		locals.withWorkspace(listSelectablePosters),
		locals.withWorkspace((db) => readSocialEngagement(db, { days: 7, limit: 5 })),
		locals.withWorkspace((db) => readSocialEngagement(db, { days: 30, limit: 5 }))
	]);

	const posterParam = url.searchParams.get('poster');
	const prefillPosterId = posters.some((poster) => poster.id === posterParam) ? posterParam : null;

	return {
		channels,
		oauthProviders: listOAuthProviderStatuses(config.oauthEnv),
		posts,
		posters,
		engagementWeek,
		engagementMonth,
		prefillPosterId,
		view,
		weekStart,
		currentWeekStart: weekStartMonday(today),
		prevWeek: shiftDate(weekStart, -7),
		nextWeek: shiftDate(weekStart, 7),
		days: weekDays(weekStart),
		today,
		channelId,
		status,
		query,
		limit: MEDSOS_POSTS_LIMIT
	};
};

export const actions: Actions = {
	createPost: async (event) => {
		const cloned = event.request.clone();
		const formData = await cloned.formData();
		const mediaFile = formData.get('mediaFile');
		let uploadedPosterId: string | null = null;
		const timezone = await event.locals.withWorkspace(workspaceTimezone);

		const aliases = { scheduledAt: 'scheduledLocal', channelIds: 'channelIds' };
		const draftParams = (
			{ title, caption, posterId, scheduledLocal }: Record<string, string>,
			data: FormData,
			uploadedId: string | null
		) => {
			const channelIds = data
				.getAll('channelIds')
				.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
			const scheduledAt = parseDatetimeLocal(scheduledLocal, timezone);
			const effectivePosterId = uploadedId ?? (posterId || null);
			return {
				title,
				caption,
				channelIds,
				...(effectivePosterId ? { posterId: effectivePosterId } : {}),
				...(scheduledAt ? { scheduledAt } : {})
			};
		};

		if (mediaFile instanceof File && mediaFile.size > 0) {
			const precheck = findAction('social_post.create_draft')!.parse(
				draftParams(formParams(formData), formData, crypto.randomUUID())
			);
			if (!precheck.success) {
				const fields = precheck.fields.map((name) => aliases[name as keyof typeof aliases] ?? name);
				return fail(400, { message: 'Isian belum sesuai.', fields });
			}
			const stored = await storePosterUpload(event.locals.withWorkspace, mediaFile);
			if ('message' in stored) return fail(400, { message: stored.message, fields: ['mediaFile'] });
			const rawTitle = formData.get('title');
			const title =
				typeof rawTitle === 'string' && rawTitle.trim().length > 0
					? rawTitle.trim().slice(0, 120)
					: mediaFile.name.slice(0, 120) || 'Gambar Medsos';

			uploadedPosterId = await event.locals.withWorkspace(async (db) => {
				const [created] = await db
					.insert(posters)
					.values({
						workspaceId: event.locals.session!.workspaceId,
						title,
						templateKey: 'canvas-v1',
						slotValues: { source: 'upload', fileId: stored.fileId },
						status: 'disetujui',
						renderFileId: stored.fileId,
						approvedBy: event.locals.session!.userId,
						approvedAt: sql`now()`,
						createdByType: 'user',
						createdById: event.locals.session!.userId
					})
					.returning({ id: posters.id });
				return created.id;
			});
		}

		return handleUserForm(
			event,
			'social_post.create_draft',
			(fields, data) => draftParams(fields, data, uploadedPosterId),
			aliases
		);
	},
	updateMonitoring: (event) =>
		handleUserForm(event, 'social_channel.update_monitoring', (_, data) => ({
			channelId: typeof data.get('channelId') === 'string' ? data.get('channelId') : '',
			monitorComments: data.get('monitorComments') === 'true',
			monitorMentions: data.get('monitorMentions') === 'true',
			monitorWeeklyInsights: data.get('monitorWeeklyInsights') === 'true',
			allowSchedulePosts: data.get('allowSchedulePosts') === 'true'
		}))
};
