import { listProducts, listSupplierPrices, listSuppliers } from '#lib/server/catalog/read.js';
import { handleUserForm, parseRupiah } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	suppliers: await locals.withWorkspace(listSuppliers),
	products: await locals.withWorkspace(listProducts),
	prices: await locals.withWorkspace(listSupplierPrices)
});

export const actions: Actions = {
	create: (event) =>
		handleUserForm(
			event,
			'po.create_draft',
			({ supplierId, expectedOn, note }, data) => {
				const quantities = data.getAll('qty').map(String);
				const prices = data.getAll('unitPriceIdr').map(String);
				return {
					supplierId,
					expectedOn,
					note,
					lines: data
						.getAll('productId')
						.map(String)
						.map((productId, index) => ({
							productId,
							qty: quantities[index].trim().replace(',', '.'),
							unitPriceIdr: parseRupiah(prices[index] ?? '')
						}))
						.filter((line) => line.productId)
				};
			},
			{ lines: 'productId' }
		)
};
