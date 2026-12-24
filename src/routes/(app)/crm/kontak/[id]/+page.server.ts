import { error } from '@sveltejs/kit';
import { crmDetailActions, requireId } from '#lib/server/crm/forms.js';
import { getContactDetail, listTasks, listTimeline, tagsByOwner } from '#lib/server/crm/read.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	const id = requireId(params.id);
	const detail = await locals.withWorkspace(async (db) => {
		const contact = await getContactDetail(db, id);
		if (!contact) return null;
		const owner = { contactId: id };
		return {
			contact,
			tags: (await tagsByOwner(db, 'contact', [id])).get(id) ?? [],
			tasks: await listTasks(db, { owner }),
			timeline: await listTimeline(db, owner)
		};
	});
	if (!detail) error(404, 'Kontak tidak ditemukan');
	return detail;
};

export const actions: Actions = crmDetailActions;
