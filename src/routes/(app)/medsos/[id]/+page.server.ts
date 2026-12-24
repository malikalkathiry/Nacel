import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { parseDatetimeLocal, toDatetimeLocal } from '#lib/medsos/posts.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import {
	getSocialPost,
	listSelectablePosters,
	listSocialChannels
} from '#lib/server/medsos/read.js';
import { workspaceTimezone, workspaceToday } from '#lib/server/shift/read.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	if (!z.uuid().safeParse(params.id).success) error(404, 'Posting tidak ditemukan');
	const [post, channels, posters, today, timezone] = await Promise.all([
		locals.withWorkspace((db) => getSocialPost(db, params.id)),
		locals.withWorkspace((db) => listSocialChannels(db)),
		locals.withWorkspace(listSelectablePosters),
		locals.withWorkspace(workspaceToday),
		locals.withWorkspace(workspaceTimezone)
	]);
	if (!post) error(404, 'Posting tidak ditemukan');

	return {
		post,
		channels,
		posters,
		defaultSchedule: toDatetimeLocal(post.scheduledAt, timezone) || `${today}T19:00`
	};
};

export const actions: Actions = {
	updateDraft: async (event) => {
		const timezone = await event.locals.withWorkspace(workspaceTimezone);
		return handleUserForm(
			event,
			'social_post.update_draft',
			({ title, caption, posterId, scheduledLocal }, data) => {
				const channelIds = data
					.getAll('channelIds')
					.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
				const scheduledAt = parseDatetimeLocal(scheduledLocal, timezone);
				return {
					postId: event.params.id,
					title,
					caption,
					channelIds,
					posterId: posterId ? posterId : null,
					scheduledAt: scheduledAt ?? null
				};
			},
			{ scheduledAt: 'scheduledLocal', channelIds: 'channelIds' }
		);
	},
	schedule: async (event) => {
		const timezone = await event.locals.withWorkspace(workspaceTimezone);
		return handleUserForm(
			event,
			'social_post.schedule',
			({ scheduledLocal }) => {
				const scheduledAt = parseDatetimeLocal(scheduledLocal, timezone);
				return {
					postId: event.params.id,
					...(scheduledAt ? { scheduledAt } : {})
				};
			},
			{ scheduledAt: 'scheduledLocal' }
		);
	},
	cancel: (event) =>
		handleUserForm(event, 'social_post.cancel', () => ({ postId: event.params.id }))
};
