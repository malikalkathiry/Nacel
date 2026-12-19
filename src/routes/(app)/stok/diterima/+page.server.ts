import { listLocations, listReceivedItems } from '#lib/server/catalog/read.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	items: await locals.withWorkspace(listReceivedItems),
	locations: await locals.withWorkspace(listLocations)
});
