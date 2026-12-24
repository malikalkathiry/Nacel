import { error } from '@sveltejs/kit';
import { toDateKey, weekStartMonday } from '#lib/medsos/posts.js';
import { listSocialPosts } from '#lib/server/medsos/read.js';
import { workspaceTimezone, workspaceToday } from '#lib/server/shift/read.js';
import { datePattern, isRealDate, shiftDate } from '#lib/shift/times.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	if (!datePattern.test(params.tanggal) || !isRealDate(params.tanggal)) {
		error(404, 'Tanggal tidak valid');
	}
	const [posts, timezone, today] = await Promise.all([
		locals.withWorkspace((db) => listSocialPosts(db)),
		locals.withWorkspace(workspaceTimezone),
		locals.withWorkspace(workspaceToday)
	]);
	const items = posts
		.filter(
			(post) =>
				post.scheduledAt !== null && toDateKey(post.scheduledAt, timezone) === params.tanggal
		)
		.sort((a, b) => a.scheduledAt!.getTime() - b.scheduledAt!.getTime());
	return {
		date: params.tanggal,
		today,
		prevDate: shiftDate(params.tanggal, -1),
		nextDate: shiftDate(params.tanggal, 1),
		weekStart: weekStartMonday(params.tanggal),
		posts: items
	};
};
