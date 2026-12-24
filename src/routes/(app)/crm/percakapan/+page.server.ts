import { crmDetailActions } from '#lib/server/crm/forms.js';
import { listConversations } from '#lib/server/crm/read.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	conversations: await locals.withWorkspace((db) => listConversations(db))
});

export const actions: Actions = { logMessage: crmDetailActions.logMessage };
