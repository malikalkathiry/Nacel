import { listLocations, listProducts, listStockBuckets } from '#lib/server/catalog/read.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	products: await locals.withWorkspace(listProducts),
	locations: await locals.withWorkspace(listLocations),
	buckets: await locals.withWorkspace(listStockBuckets)
});

export const actions: Actions = {
	createProduct: (event) => handleUserForm(event, 'product.create'),
	createLocation: (event) => handleUserForm(event, 'stock_location.create'),
	adjustStock: (event) =>
		handleUserForm(
			event,
			'stock.adjust',
			({ productId, direction, qty, note, locationId, batch, expiresOn }) => ({
				productId,
				qtyDelta: direction === 'tambah' ? qty : `-${qty}`,
				reason: direction === 'rusak' ? 'rusak' : 'penyesuaian',
				note,
				locationId,
				batch,
				expiresOn
			}),
			{ qtyDelta: 'qty', reason: 'direction' }
		)
};
