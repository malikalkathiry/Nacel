import { error } from '@sveltejs/kit';
import { crmDetailActions, requireId } from '#lib/server/crm/forms.js';
import { getConversation } from '#lib/server/crm/read.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params }) => {
	const id = requireId(params.id);
	const conversation = await locals.withWorkspace((db) => getConversation(db, id));
	if (!conversation) error(404, 'Percakapan tidak ditemukan');
	return { conversation };
};

export const actions: Actions = {
	logMessage: crmDetailActions.logMessage,
	replyWhatsapp: (event) =>
		handleUserForm(event, 'whatsapp.send', ({ peer, message }) => ({ toNumber: peer, message })),
	setStatus: (event) =>
		handleUserForm(event, 'crm_conversation.set_status', ({ conversationId, version, status }) => ({
			conversationId,
			version: Number(version),
			status
		}))
};
