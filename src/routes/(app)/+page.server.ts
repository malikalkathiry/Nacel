import { dashboardSummary } from '#lib/server/dashboard/read.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => {
	const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
	return { summary: await locals.withWorkspace((db) => dashboardSummary(db, today)) };
};
