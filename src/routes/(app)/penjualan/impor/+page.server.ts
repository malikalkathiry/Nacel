import { createHash } from 'node:crypto';
import { fail } from '@sveltejs/kit';
import {
	MAX_IMPORT_BYTES,
	MAX_IMPORT_ROWS,
	parseDelimitedText,
	parseUnitPrice
} from '#lib/sales/import.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import { listProducts } from '#lib/server/catalog/read.js';
import {
	getSalesImportBatch,
	listChannelListings,
	listSalesImportBatches
} from '#lib/server/sales/read.js';
import type { Actions, PageServerLoad } from './$types';

const unknownProductReason = 'Produk/SKU tidak ditemukan';

export const load: PageServerLoad = async ({ locals, url }) => {
	const batches = await locals.withWorkspace(listSalesImportBatches);
	const requestedId = url.searchParams.get('batch');
	const targetId = requestedId ?? batches.find((b) => b.status === 'draf')?.id ?? null;
	const activeBatch = targetId
		? await locals.withWorkspace((db) => getSalesImportBatch(db, targetId))
		: null;
	const needsProducts = activeBatch?.rows.some((row) => row.errorReason === unknownProductReason);
	return {
		batches,
		activeBatch,
		listings: await locals.withWorkspace(listChannelListings),
		products: needsProducts ? await locals.withWorkspace(listProducts) : []
	};
};

export const actions: Actions = {
	create: async (event) => {
		const cloned = event.request.clone();
		const formData = await cloned.formData();
		const rawCsv = formData.get('csvText');
		const csvText = typeof rawCsv === 'string' ? rawCsv : '';
		if (!csvText.trim()) return fail(400, { error: 'Berkas CSV/TSV kosong.' });
		if (Buffer.byteLength(csvText, 'utf8') > MAX_IMPORT_BYTES)
			return fail(400, { error: 'Ukuran berkas melebihi batas 2 MB.' });

		const parsed = parseDelimitedText(csvText);
		if (parsed.headers.length === 0 || parsed.rows.length === 0)
			return fail(400, { error: 'Berkas tidak memiliki baris data.' });
		if (parsed.rows.length > MAX_IMPORT_ROWS)
			return fail(400, { error: `Jumlah baris melebihi batas ${MAX_IMPORT_ROWS} baris.` });

		const headerIndex = new Map(parsed.headers.map((header, index) => [header, index]));
		const cell = (row: string[], fieldName: string) => {
			const rawHeader = formData.get(fieldName);
			const header = typeof rawHeader === 'string' ? rawHeader : '';
			if (!header) return null;
			const idx = headerIndex.get(header);
			if (idx === undefined) return null;
			const value = row[idx]?.trim() ?? '';
			return value || null;
		};

		const fileSha256 = createHash('sha256').update(csvText, 'utf8').digest('hex');
		const rows = parsed.rows.map((row, index) => ({
			rowNo: index + 1,
			externalRef: cell(row, 'colExternalRef'),
			orderedOn: cell(row, 'colOrderedOn'),
			buyerName: cell(row, 'colBuyerName'),
			buyerPhone: cell(row, 'colBuyerPhone'),
			buyerHandle: cell(row, 'colBuyerHandle'),
			skuRaw: cell(row, 'colSku'),
			productNameRaw: cell(row, 'colProductName'),
			qty: cell(row, 'colQty'),
			unitPriceIdr: parseUnitPrice(cell(row, 'colUnitPriceIdr') ?? undefined),
			statusRaw: cell(row, 'colStatus')
		}));
		const skipStatuses = formData.getAll('skipStatus').map(String);

		return handleUserForm(event, 'sales_import.create', ({ channel, fileName }) => ({
			channel,
			fileName,
			fileSha256,
			rows,
			skipStatuses
		}));
	},
	reclassify: (event) =>
		handleUserForm(event, 'sales_import.reclassify', ({ batchId }) => ({ batchId })),
	mapListing: (event) =>
		handleUserForm(event, 'channel_listing.map', ({ channel, channelSku, productId }) => ({
			mappings: [{ channel, channelSku, productId }]
		})),
	unmapListing: (event) =>
		handleUserForm(event, 'channel_listing.unmap', ({ listingId }) => ({ listingId })),
	cancel: (event) =>
		handleUserForm(event, 'sales_import.cancel', ({ batchId }) => ({
			batchId
		})),
	commit: (event) =>
		handleUserForm(event, 'sales_import.commit', ({ batchId, mode }) => ({
			batchId,
			mode: mode || 'menunggu'
		}))
};
