import { listContacts, listOrganizations } from '#lib/server/catalog/read.js';
import { handleUserForm, normalizePhone } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	contacts: await locals.withWorkspace(listContacts),
	organizations: await locals.withWorkspace(listOrganizations)
});

export const actions: Actions = {
	createContact: (event) =>
		handleUserForm(
			event,
			'contact.create',
			({ phone, ...rest }) => ({
				...rest,
				...(phone ? { phoneE164: normalizePhone(phone) } : {})
			}),
			{ phoneE164: 'phone' }
		),
	createOrganization: (event) => handleUserForm(event, 'organization.create')
};
