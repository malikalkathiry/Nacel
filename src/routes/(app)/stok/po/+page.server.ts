import { listPurchaseOrders } from '#lib/server/catalog/read.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	orders: await locals.withWorkspace(listPurchaseOrders)
});
