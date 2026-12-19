import { listProducts } from '#lib/server/catalog/read.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	products: await locals.withWorkspace(listProducts)
});

export const actions: Actions = {
	createProduct: (event) => handleUserForm(event, 'product.create'),
	adjustStock: (event) =>
		handleUserForm(
			event,
			'stock.adjust',
			({ productId, direction, qty, note }) => ({
				productId,
				qtyDelta: direction === 'tambah' ? qty : `-${qty}`,
				reason: direction === 'rusak' ? 'rusak' : 'penyesuaian',
				note
			}),
			{ qtyDelta: 'qty', reason: 'direction' }
		)
};
