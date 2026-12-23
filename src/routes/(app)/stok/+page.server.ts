import { handleCatalogImportAction } from '#lib/server/catalog/import-action.js';
import {
	countArchivedProducts,
	listArchivedProducts,
	listLocations,
	listProducts,
	listStockBuckets
} from '#lib/server/catalog/read.js';
import { handleUserForm, parseRupiah } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const archived = url.searchParams.get('arsip') === '1';
	return {
		archived,
		products: await locals.withWorkspace(listProducts),
		archivedProducts: archived ? await locals.withWorkspace(listArchivedProducts) : [],
		archivedCount: await locals.withWorkspace(countArchivedProducts),
		locations: await locals.withWorkspace(listLocations),
		buckets: await locals.withWorkspace(listStockBuckets)
	};
};

export const actions: Actions = {
	createProduct: (event) =>
		handleUserForm(
			event,
			'product.create',
			({ sellPriceIdr, ...rest }) => ({
				...rest,
				...(sellPriceIdr ? { sellPriceIdr: parseRupiah(sellPriceIdr) } : {})
			}),
			{ sellPriceIdr: 'sellPriceIdr' }
		),
	setSellPrice: (event) =>
		handleUserForm(
			event,
			'product.set_price',
			({ productId, sellPriceIdr }) => ({
				productId,
				sellPriceIdr: parseRupiah(sellPriceIdr ?? '')
			}),
			{ sellPriceIdr: 'sellPriceIdr' }
		),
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
		),
	importProducts: (event) => handleCatalogImportAction(event, 'catalog.import_products'),
	archiveProduct: (event) => handleUserForm(event, 'product.archive'),
	restoreProduct: (event) => handleUserForm(event, 'product.restore')
};
