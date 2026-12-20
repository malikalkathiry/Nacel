import { handleUserForm, normalizePhone } from '#lib/server/gateway/form.js';
import { listStaff } from '#lib/server/shift/read.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	staff: await locals.withWorkspace(listStaff)
});

export const actions: Actions = {
	createStaff: (event) =>
		handleUserForm(
			event,
			'staff.create',
			({ phone, ...rest }) => ({
				...rest,
				...(phone ? { phoneE164: normalizePhone(phone) } : {})
			}),
			{ phoneE164: 'phone' }
		),
	updateStaff: (event) =>
		handleUserForm(
			event,
			'staff.update',
			({ staffId, version, name, phone, roleTitle, notes }) => ({
				staffId,
				version: Number(version),
				name,
				phoneE164: phone ? normalizePhone(phone) : null,
				roleTitle: roleTitle ?? null,
				notes: notes ?? null
			}),
			{ phoneE164: 'phone' }
		),
	archiveStaff: (event) =>
		handleUserForm(event, 'staff.archive', ({ staffId, version }) => ({
			staffId,
			version: Number(version)
		}))
};
