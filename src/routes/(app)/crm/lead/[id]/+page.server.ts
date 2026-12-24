import { error } from '@sveltejs/kit';
import { crmDetailActions, requireId } from '#lib/server/crm/forms.js';
import { getLeadDetail, listTasks, listTimeline, tagsByOwner } from '#lib/server/crm/read.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	const id = requireId(params.id);
	const detail = await locals.withWorkspace(async (db) => {
		const lead = await getLeadDetail(db, id);
		if (!lead) return null;
		const owner = { leadId: id };
		return {
			lead,
			tags: (await tagsByOwner(db, 'lead', [id])).get(id) ?? [],
			tasks: await listTasks(db, { owner }),
			timeline: await listTimeline(db, owner)
		};
	});
	if (!detail) error(404, 'Lead tidak ditemukan');
	return detail;
};

export const actions: Actions = crmDetailActions;
