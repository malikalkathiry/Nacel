import { z } from 'zod';
import {
	parseJakartaDatetimeLocal,
	socialPostStatuses,
	weekDays,
	weekStartMonday,
	type SocialPostStatus
} from '#lib/medsos/posts.js';
import { config } from '#lib/server/config.js';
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
	createPost: (event) =>
		handleUserForm(
			event,
			'social_post.create_draft',
			({ title, caption, posterId, scheduledLocal }, data) => {
				const channelIds = data
					.getAll('channelIds')
					.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
				const scheduledAt = parseJakartaDatetimeLocal(scheduledLocal);
				return {
					title,
					caption,
					channelIds,
					...(posterId ? { posterId } : {}),
					...(scheduledAt ? { scheduledAt } : {})
				};
			},
			{ scheduledAt: 'scheduledLocal', channelIds: 'channelIds' }
		),
	updateMonitoring: (event) =>
		handleUserForm(event, 'social_channel.update_monitoring', (_, data) => ({
			channelId: typeof data.get('channelId') === 'string' ? data.get('channelId') : '',
			monitorComments: data.get('monitorComments') === 'true',
			monitorMentions: data.get('monitorMentions') === 'true',
			monitorWeeklyInsights: data.get('monitorWeeklyInsights') === 'true',
			allowSchedulePosts: data.get('allowSchedulePosts') === 'true'
		}))
};
