import { handleUserForm } from '#lib/server/gateway/form.js';
import { listShiftTypes } from '#lib/server/shift/read.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	shiftTypes: await locals.withWorkspace(listShiftTypes)
});

export const actions: Actions = {
	createShiftType: (event) => handleUserForm(event, 'shift_type.create'),
	updateShiftType: (event) =>
		handleUserForm(event, 'shift_type.update', ({ shiftTypeId, version, ...rest }) => ({
			shiftTypeId,
			version: Number(version),
			...rest
		})),
	archiveShiftType: (event) =>
		handleUserForm(event, 'shift_type.archive', ({ shiftTypeId, version }) => ({
			shiftTypeId,
			version: Number(version)
		}))
};
