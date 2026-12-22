import {
	countArchivedContacts,
	listContacts,
	listOrganizations
} from '#lib/server/catalog/read.js';
import { handleUserForm, normalizePhone } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

const optionalFields = ['businessName', 'email', 'source', 'notes', 'organizationId'] as const;

export const load: PageServerLoad = async ({ locals, url }) => {
	const query = url.searchParams.get('q')?.trim().slice(0, 80) ?? '';
	const archived = url.searchParams.get('arsip') === '1';
	return {
		query,
		archived,
		contacts: await locals.withWorkspace((db) => listContacts(db, query, archived)),
		archivedCount: await locals.withWorkspace(countArchivedContacts),
		organizations: await locals.withWorkspace(listOrganizations)
	};
};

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
	updateContact: (event) =>
		handleUserForm(
			event,
			'contact.update',
			({ contactId, version, name, phone, ...rest }) => ({
				contactId,
				version: Number(version),
				name,
				phoneE164: phone ? normalizePhone(phone) : null,
				...Object.fromEntries(optionalFields.map((field) => [field, rest[field] ?? null]))
			}),
			{ phoneE164: 'phone' }
		),
	archiveContact: (event) =>
		handleUserForm(event, 'contact.archive', ({ contactId, version }) => ({
			contactId,
			version: Number(version)
		})),
	restoreContact: (event) =>
		handleUserForm(event, 'contact.restore', ({ contactId, version }) => ({
			contactId,
			version: Number(version)
		}))
};
