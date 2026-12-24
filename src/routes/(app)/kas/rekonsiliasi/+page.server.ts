import { z } from 'zod';
import {
	getCashReconciliationDetail,
	listCashAccounts,
	listCashReconciliations
} from '#lib/server/cash/read.js';
import { handleUserForm, parseRupiah } from '#lib/server/gateway/form.js';
import { workspaceToday } from '#lib/server/shift/read.js';
import type { Actions, PageServerLoad } from './$types';

function parseSignedBalance(raw: string) {
	const text = raw.trim();
	const negative = text.startsWith('-');
	const unsigned = negative ? text.slice(1).trim() : text;
	const value = parseRupiah(unsigned);
	return Number.isNaN(value) ? Number.NaN : negative ? -value : value;
}

export const load: PageServerLoad = async ({ locals, url }) => {
	const accParam = url.searchParams.get('rekening')?.trim() ?? '';
	const accParsed = z.uuid().safeParse(accParam);
	const sesParam = url.searchParams.get('sesi')?.trim() ?? '';
	const sesParsed = z.uuid().safeParse(sesParam);

	const accounts = await locals.withWorkspace(listCashAccounts);
	const accountId = accParsed.success ? accParsed.data : (accounts[0]?.id ?? '');
	const sessions = await locals.withWorkspace((db) =>
		listCashReconciliations(db, accountId || undefined)
	);
	const selectedSessionId =
		(sesParsed.success ? sesParsed.data : null) ??
		sessions.find((s) => s.status === 'draf')?.id ??
		sessions[0]?.id ??
		null;
	const activeSession = selectedSessionId
		? await locals.withWorkspace((db) => getCashReconciliationDetail(db, selectedSessionId))
		: null;

	const today = await locals.withWorkspace(workspaceToday);
	const monthStart = `${today.slice(0, 8)}01`;

	return {
		accounts,
		accountId,
		sessions,
		activeSession,
		today,
		monthStart
	};
};

export const actions: Actions = {
	start: (event) =>
		handleUserForm(
			event,
			'cash_reconciliation.start',
			({ accountId, periodStart, periodEnd, statementEndingBalanceIdr }) => ({
				accountId,
				periodStart,
				periodEnd,
				statementEndingBalanceIdr: parseSignedBalance(statementEndingBalanceIdr ?? '')
			})
		),
	toggle: (event) =>
		handleUserForm(
			event,
			'cash_reconciliation.toggle',
			({ reconciliationId, transactionId, checked }) => ({
				reconciliationId,
				transactionId,
				checked: checked === 'true'
			})
		),
	cancel: (event) =>
		handleUserForm(event, 'cash_reconciliation.cancel', ({ reconciliationId }) => ({
			reconciliationId
		})),
	complete: (event) =>
		handleUserForm(event, 'cash_reconciliation.complete', ({ reconciliationId }) => ({
			reconciliationId
		}))
};
