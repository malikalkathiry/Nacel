import { parseDashboardPeriod } from '#lib/dashboard.js';
import { dashboardSummary } from '#lib/server/dashboard/read.js';
import { workspaceToday } from '#lib/server/shift/read.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const days = parseDashboardPeriod(
		url.searchParams.get('hari') ?? url.searchParams.get('periode')
	);
	return {
		days,
		summary: await locals.withWorkspace(async (db) =>
			dashboardSummary(db, await workspaceToday(db), days)
		)
	};
};
