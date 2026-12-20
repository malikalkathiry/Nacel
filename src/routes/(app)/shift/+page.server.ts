import { handleUserForm } from '#lib/server/gateway/form.js';
import {
	listShiftTypes,
	listStaff,
	rosterOverview,
	workspaceToday
} from '#lib/server/shift/read.js';
import { monthPattern, shiftMonth } from '#lib/shift/times.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const today = await locals.withWorkspace(workspaceToday);
	const requested = url.searchParams.get('bulan') ?? '';
	const month = monthPattern.test(requested) ? requested : today.slice(0, 7);
	return {
		month,
		today,
		currentMonth: today.slice(0, 7),
		previousMonth: shiftMonth(month, -1),
		nextMonth: shiftMonth(month, 1),
		...(await locals.withWorkspace((db) => rosterOverview(db, month))),
		activeStaff: await locals.withWorkspace(listStaff),
		shiftTypes: await locals.withWorkspace(listShiftTypes)
	};
};

export const actions: Actions = {
	assignShift: (event) => handleUserForm(event, 'shift.assign'),
	removeShift: (event) =>
		handleUserForm(event, 'shift.remove', ({ shiftId, version }) => ({
			shiftId,
			version: Number(version)
		})),
	releaseRoster: (event) =>
		handleUserForm(event, 'roster.release', ({ month }, data) => ({
			month,
			shiftIds: data.getAll('shiftIds').filter((id) => typeof id === 'string')
		}))
};
