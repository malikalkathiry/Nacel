import { listPriceableProducts } from '#lib/server/catalog/read.js';
import { handlePosterForm } from '#lib/server/studio/submit.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	products: await locals.withWorkspace(listPriceableProducts)
});

export const actions: Actions = {
	buat: (event) => handlePosterForm(event, 'poster.create_draft')
};
