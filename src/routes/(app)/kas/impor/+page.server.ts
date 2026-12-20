import { createHash } from 'node:crypto';
import { fail } from '@sveltejs/kit';
import { MAX_IMPORT_BYTES, MAX_IMPORT_ROWS, parseDelimitedText } from '#lib/cash/import.js';
import {
	getCashImportBatch,
	listCashAccounts,
	listCashImportBatches
} from '#lib/server/cash/read.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const [accounts, batches] = await Promise.all([
		locals.withWorkspace(listCashAccounts),
		locals.withWorkspace((db) => listCashImportBatches(db))
	]);
	const requestedId = url.searchParams.get('batch');
	const targetId = requestedId ?? batches.find((b) => b.status === 'draf')?.id ?? null;
	const activeBatch = targetId
		? await locals.withWorkspace((db) => getCashImportBatch(db, targetId))
		: null;
	return { accounts, batches, activeBatch };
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
			trxDateRaw: cell(row, 'colTrxDate'),
			description: cell(row, 'colDescription'),
			externalRef: cell(row, 'colExternalRef'),
			amountRaw: cell(row, 'colAmount'),
			creditInRaw: cell(row, 'colCreditIn'),
			debitOutRaw: cell(row, 'colDebitOut')
		}));

		return handleUserForm(event, 'cash_import.create', ({ accountId, fileName }) => ({
			accountId,
			fileName,
			fileSha256,
			rows
		}));
	},
	cancel: (event) =>
		handleUserForm(event, 'cash_import.cancel', ({ batchId }) => ({
			batchId
		})),
	commit: (event) =>
		handleUserForm(event, 'cash_import.commit', ({ batchId }) => ({
			batchId
		}))
};
