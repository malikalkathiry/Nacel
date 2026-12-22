import { fail } from '@sveltejs/kit';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	parseJakartaDatetimeLocal,
	socialPostStatuses,
	weekDays,
	weekStartMonday,
	type SocialPostStatus
} from '#lib/medsos/posts.js';
import { uploadLimits } from '#lib/studio/templates.js';
import { config } from '#lib/server/config.js';
import { posters } from '#lib/server/db/schema.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import { expireExpiredOAuthChannels, listOAuthProviderStatuses } from '#lib/server/medsos/oauth.js';
import {
	listSelectablePosters,
	listSocialChannels,
	listSocialPosts,
	MEDSOS_POSTS_LIMIT
} from '#lib/server/medsos/read.js';
import { workspaceToday } from '#lib/server/shift/read.js';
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

	const [channels, posts, posters] = await Promise.all([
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
		locals.withWorkspace(listSelectablePosters)
	]);

	const posterParam = url.searchParams.get('poster');
	const prefillPosterId = posters.some((poster) => poster.id === posterParam) ? posterParam : null;

	return {
		channels,
		oauthProviders: listOAuthProviderStatuses(config.oauthEnv),
		posts,
		posters,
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

		if (mediaFile instanceof File && mediaFile.size > 0) {
			if (!['image/png', 'image/jpeg', 'image/webp'].includes(mediaFile.type)) {
				return fail(400, { message: 'Gambar harus berformat PNG, JPG, atau WebP.' });
			}
			if (mediaFile.size > 4 * 1024 * 1024) {
				return fail(400, { message: 'Ukuran gambar maksimal 4 MB.' });
			}
			const bytes = Buffer.from(await mediaFile.arrayBuffer());
			const rawTitle = formData.get('title');
			const title =
				typeof rawTitle === 'string' && rawTitle.trim().length > 0
					? rawTitle.trim().slice(0, 120)
					: mediaFile.name.slice(0, 120) || 'Gambar Medsos';

			uploadedPosterId = await event.locals.withWorkspace(async (db) => {
				const res = await db.execute<{ id: string }>(
					sql`SELECT store_poster_upload(${mediaFile.name.slice(0, 120)}, ${mediaFile.type}, ${bytes}, ${uploadLimits.maxFilesPerWorkspace}) AS id`
				);
				const fileId = res.rows[0].id;
				const [created] = await db
					.insert(posters)
					.values({
						workspaceId: event.locals.session!.workspaceId,
						title,
						templateKey: 'canvas-v1',
						slotValues: { source: 'upload', fileId },
						status: 'disetujui',
						renderFileId: fileId,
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
			({ title, caption, posterId, scheduledLocal }, data) => {
				const channelIds = data
					.getAll('channelIds')
					.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
				const scheduledAt = parseJakartaDatetimeLocal(scheduledLocal);
				const effectivePosterId = uploadedPosterId ?? (posterId || null);
				return {
					title,
					caption,
					channelIds,
					...(effectivePosterId ? { posterId: effectivePosterId } : {}),
					...(scheduledAt ? { scheduledAt } : {})
				};
			},
			{ scheduledAt: 'scheduledLocal', channelIds: 'channelIds' }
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
