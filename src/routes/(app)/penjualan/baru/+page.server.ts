import { listContacts, listProducts } from '#lib/server/catalog/read.js';
import { handleUserForm, parseRupiah } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	products: await locals.withWorkspace(listProducts),
	contacts: await locals.withWorkspace(listContacts)
});

export const actions: Actions = {
	create: (event) =>
		handleUserForm(
			event,
			'sales_order.create',
			(
				{
					channel,
					externalRef,
					contactId,
					buyerName,
					buyerPhone,
					buyerHandle,
					buyerHandleKind,
					orderedOn,
					targetOn,
					note
				},
				data
			) => {
				const quantities = data.getAll('qty').map(String);
				const prices = data.getAll('unitPriceIdr').map(String);
				return {
					channel,
					externalRef,
					contactId,
					buyerName,
					buyerPhone,
					buyerHandle,
					buyerHandleKind,
					orderedOn,
					targetOn,
					note,
					lines: data
						.getAll('productId')
						.map(String)
						.map((productId, index) => ({
							productId,
							qty: (quantities[index] ?? '').trim().replace(',', '.'),
							unitPriceIdr: parseRupiah(prices[index] ?? '')
						}))
						.filter((line) => line.productId)
				};
			},
			{ lines: 'productId' }
		)
};
