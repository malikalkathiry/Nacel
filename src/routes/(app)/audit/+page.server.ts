import { auditOverview } from '#lib/server/gateway/read.js';
import type { PageServerLoad } from './$types';

const pageSize = 100;
const maxShown = 5000;

export const load: PageServerLoad = async ({ locals, url }) => {
	const requested = Number(url.searchParams.get('tampil')) || pageSize;
	const limit = Math.min(Math.max(requested, pageSize), maxShown);
	const overview = await locals.withWorkspace((db) => auditOverview(db, limit));
	return { ...overview, pageSize, maxShown };
};
