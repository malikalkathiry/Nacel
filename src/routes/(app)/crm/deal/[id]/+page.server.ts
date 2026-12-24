import { error } from '@sveltejs/kit';
import { crmDetailActions, requireId } from '#lib/server/crm/forms.js';
import { getDealDetail, listTasks, listTimeline } from '#lib/server/crm/read.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	const id = requireId(params.id);
	const detail = await locals.withWorkspace(async (db) => {
		const deal = await getDealDetail(db, id);
		if (!deal) return null;
		const owner = { dealId: id };
		return {
			deal,
			tasks: await listTasks(db, { owner }),
			timeline: await listTimeline(db, owner)
		};
	});
	if (!detail) error(404, 'Deal tidak ditemukan');
	return detail;
};

export const actions: Actions = crmDetailActions;
