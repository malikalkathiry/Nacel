import { listOrganizations } from '#lib/server/catalog/read.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	organizations: await locals.withWorkspace(listOrganizations)
});

export const actions: Actions = {
	createOrganization: (event) => handleUserForm(event, 'organization.create')
};
