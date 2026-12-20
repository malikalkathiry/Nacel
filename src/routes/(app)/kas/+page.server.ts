import { z } from 'zod';
import { CASH_TRANSACTIONS_LIMIT, listCashPageData } from '#lib/server/cash/read.js';
import { handleUserForm, parseRupiah } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const accountRaw = url.searchParams.get('rekening')?.trim() ?? '';
	const accountParsed = z.uuid().safeParse(accountRaw);
	const accountId = accountParsed.success ? accountParsed.data : '';
	const tabRaw = url.searchParams.get('tab')?.trim();
	const tab: 'semua' | 'belum' = tabRaw === 'belum' ? 'belum' : 'semua';
	const query = url.searchParams.get('q')?.trim().slice(0, 80) ?? '';
	const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());

	const pageData = await locals.withWorkspace((db) =>
		listCashPageData(db, {
			accountId: accountId || undefined,
			tab,
			query: query || undefined
		})
	);

	return {
		...pageData,
		accountId,
		tab,
		query,
		today,
		limit: CASH_TRANSACTIONS_LIMIT
	};
};

export const actions: Actions = {
	createAccount: (event) =>
		handleUserForm(
			event,
			'cash_account.create',
			({ openingBalanceIdr, accountNumberLast4, ...rest }) => ({
				...rest,
				...(accountNumberLast4 ? { accountNumberLast4 } : {}),
				openingBalanceIdr: parseRupiah(openingBalanceIdr ?? '0')
			})
		),
	archiveAccount: (event) =>
		handleUserForm(event, 'cash_account.archive', ({ accountId }) => ({ accountId })),
	recordIn: (event) =>
		handleUserForm(
			event,
			'cash_transaction.record_in',
			({ amountIdr, categoryId, salesOrderId, externalRef, trxDate, ...rest }) => ({
				...rest,
				amountIdr: parseRupiah(amountIdr ?? ''),
				...(categoryId ? { categoryId } : {}),
				...(salesOrderId ? { salesOrderId } : {}),
				...(externalRef ? { externalRef } : {}),
				...(trxDate ? { trxDate } : {})
			})
		),
	recordOut: (event) =>
		handleUserForm(
			event,
			'cash_transaction.record_out',
			({ amountIdr, categoryId, purchaseOrderId, externalRef, trxDate, ...rest }) => ({
				...rest,
				amountIdr: parseRupiah(amountIdr ?? ''),
				...(categoryId ? { categoryId } : {}),
				...(purchaseOrderId ? { purchaseOrderId } : {}),
				...(externalRef ? { externalRef } : {}),
				...(trxDate ? { trxDate } : {})
			})
		),
	categorize: (event) =>
		handleUserForm(
			event,
			'cash_transaction.categorize',
			({ transactionId, categoryId, trxKind, salesOrderId, purchaseOrderId }) => ({
				transactionId,
				categoryId,
				...(trxKind ? { trxKind } : {}),
				...(salesOrderId ? { salesOrderId } : {}),
				...(purchaseOrderId ? { purchaseOrderId } : {})
			})
		),
	match: (event) =>
		handleUserForm(
			event,
			'cash_transaction.match',
			({ draftTransactionId, targetTransactionId }) => ({
				draftTransactionId,
				targetTransactionId
			})
		),
	void: (event) =>
		handleUserForm(event, 'cash_transaction.void', ({ transactionId }) => ({ transactionId }))
};
