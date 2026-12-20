import { listContacts, listDeals, listOrganizations } from '#lib/server/catalog/read.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	deals: await locals.withWorkspace(listDeals),
	contacts: await locals.withWorkspace((db) => listContacts(db)),
	organizations: await locals.withWorkspace(listOrganizations)
});

const rupiahDigits = (value: string) => Number(value.replace(/\D/g, ''));

export const actions: Actions = {
	createDeal: (event) =>
		handleUserForm(
			event,
			'deal.create',
			({ valueIdr, ...rest }) => ({
				...rest,
				...(valueIdr ? { valueIdr: rupiahDigits(valueIdr) } : {})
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
