import { salesChannels } from '#lib/sales/orders.js';
import { listContacts } from '#lib/server/catalog/read.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import { listContactIdentities } from '#lib/server/sales/read.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const query = url.searchParams.get('q')?.trim().slice(0, 80) ?? '';
	const rawChannel = url.searchParams.get('kanal') ?? 'semua';
	const channel = (salesChannels as readonly string[]).includes(rawChannel) ? rawChannel : 'semua';

	const identities = await locals.withWorkspace((db) =>
		listContactIdentities(db, {
			query,
			channel: channel === 'semua' ? undefined : channel
		})
	);
	const contacts = await locals.withWorkspace((db) => listContacts(db));
	return { identities, contacts, query, channel };
};

export const actions: Actions = {
	link: (event) =>
		handleUserForm(event, 'contact_identity.link', ({ contactId, channel, handle }) => ({
			contactId,
			channel,
			handle
		})),
	unlink: (event) =>
		handleUserForm(event, 'contact_identity.unlink', ({ identityId }) => ({
			identityId
		}))
};
