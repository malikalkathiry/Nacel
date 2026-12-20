import { listContacts, listDeals, listOrganizations } from '#lib/server/catalog/read.js';
import { handleUserForm, parseRupiah } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	deals: await locals.withWorkspace(listDeals),
	contacts: await locals.withWorkspace((db) => listContacts(db)),
	organizations: await locals.withWorkspace(listOrganizations)
});

export const actions: Actions = {
	createDeal: (event) =>
		handleUserForm(
			event,
			'deal.create',
			({ valueIdr, ...rest }) => ({
				...rest,
				...(valueIdr ? { valueIdr: parseRupiah(valueIdr) } : {})
			}),
			{ valueIdr: 'valueIdr' }
		),
	moveStage: (event) =>
		handleUserForm(event, 'deal.move_stage', ({ dealId, version, stage, lostReason }) => ({
			dealId,
			version: Number(version),
			stage,
			...(stage === 'kalah' && lostReason ? { lostReason } : {})
		}))
};
