import { listLeads } from '#lib/server/catalog/read.js';
import { handleUserForm, normalizePhone, parseRupiah } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	leads: await locals.withWorkspace(listLeads)
});

export const actions: Actions = {
	createLead: (event) =>
		handleUserForm(
			event,
			'lead.create',
			({ phone, ...rest }) => ({
				...rest,
				...(phone ? { phoneE164: normalizePhone(phone) } : {})
			}),
			{ phoneE164: 'phone' }
		),
	setStatus: (event) =>
		handleUserForm(event, 'lead.set_status', ({ leadId, version, status }) => ({
			leadId,
			version: Number(version),
			status
		})),
	convertLead: (event) =>
		handleUserForm(
			event,
			'lead.convert',
			({ leadId, version, dealTitle, dealValueIdr, dealExpectedCloseDate }) => ({
				leadId,
				version: Number(version),
				...(dealTitle ? { dealTitle } : {}),
				...(dealValueIdr ? { valueIdr: parseRupiah(dealValueIdr) } : {}),
				...(dealExpectedCloseDate ? { expectedCloseDate: dealExpectedCloseDate } : {})
			}),
			{ valueIdr: 'dealValueIdr', expectedCloseDate: 'dealExpectedCloseDate' }
		)
};
