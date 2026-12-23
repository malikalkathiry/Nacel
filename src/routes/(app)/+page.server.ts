import { parseDashboardPeriod } from '#lib/dashboard.js';
import { dashboardSummary } from '#lib/server/dashboard/read.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
	const days = parseDashboardPeriod(
		url.searchParams.get('hari') ?? url.searchParams.get('periode')
	);
	return { days, summary: await locals.withWorkspace((db) => dashboardSummary(db, today, days)) };
};
