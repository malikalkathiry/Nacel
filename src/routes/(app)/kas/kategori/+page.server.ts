import { cashCategoryKinds, type CashCategoryKind } from '#lib/cash/ledger.js';
import { listCashCategories } from '#lib/server/cash/read.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const kindRaw = url.searchParams.get('jenis')?.trim() ?? 'semua';
	const kind = (cashCategoryKinds as readonly string[]).includes(kindRaw)
		? (kindRaw as CashCategoryKind)
		: 'semua';

	const categories = await locals.withWorkspace((db) =>
		listCashCategories(db, kind === 'semua' ? {} : { kind })
	);

	return { categories, kind };
};

export const actions: Actions = {
	createCategory: (event) => handleUserForm(event, 'cash_category.create'),
	archiveCategory: (event) =>
		handleUserForm(event, 'cash_category.archive', ({ categoryId }) => ({ categoryId }))
};
