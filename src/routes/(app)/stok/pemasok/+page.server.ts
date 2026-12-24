import { handleCatalogImportAction } from '#lib/server/catalog/import-action.js';
import { listProducts, listSupplierPrices, listSuppliers } from '#lib/server/catalog/read.js';
import {
	channelParams,
	handleUserForm,
	normalizePhone,
	parseRupiah,
	withoutPersonInputs
} from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	suppliers: await locals.withWorkspace(listSuppliers),
	prices: await locals.withWorkspace(listSupplierPrices),
	products: await locals.withWorkspace(listProducts)
});

export const actions: Actions = {
	setPrice: (event) =>
		handleUserForm(
			event,
			'supplier_price.set',
			({ unitPriceIdr, ...rest }) => ({
				...rest,
				unitPriceIdr: parseRupiah(unitPriceIdr ?? '')
			}),
			{ unitPriceIdr: 'unitPriceIdr' }
		),
	createSupplier: (event) =>
		handleUserForm(
			event,
			'supplier.create',
			({ phone, leadTimeDays, ...rest }) => ({
				...withoutPersonInputs(rest),
				...channelParams(rest),
				...(phone ? { phoneE164: normalizePhone(phone) } : {}),
				...(leadTimeDays ? { leadTimeDays: Number(leadTimeDays) } : {})
			}),
			{ phoneE164: 'phone' }
		),
	importSuppliers: (event) => handleCatalogImportAction(event, 'catalog.import_suppliers')
};
