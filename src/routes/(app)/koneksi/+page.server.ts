import { listConnectionsOverview } from '#lib/server/connections/read.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
	const overview = await locals.withWorkspace((db) => listConnectionsOverview(db));
	return {
		...overview,
		today
	};
};

export const actions: Actions = {
	configureBankEmail: (event) =>
		handleUserForm(
			event,
			'connector.configure_bank_email',
			({ cashAccountId, senderFilter, mailboxHint, effectiveFrom }) => ({
				cashAccountId,
				senderFilter,
				...(mailboxHint ? { mailboxHint } : {}),
				effectiveFrom
			})
		),
	setStatus: (event) =>
		handleUserForm(event, 'connector.set_status', ({ connectorId, status }) => ({
			connectorId,
			status
		}))
};
