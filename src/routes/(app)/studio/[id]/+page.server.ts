import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { getPoster, listPriceableProducts } from '#lib/server/catalog/read.js';
import { handleUserForm } from '#lib/server/gateway/form.js';
import { handlePosterForm } from '#lib/server/studio/submit.js';
import { findTemplate } from '#lib/studio/templates.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, params, depends }) => {
	depends('studio:detail');
	if (!z.uuid().safeParse(params.id).success) error(404, 'Poster tidak ditemukan');
	const poster = await locals.withWorkspace((db) => getPoster(db, params.id));
	const template = poster && findTemplate(poster.templateKey);
	if (!poster || !template) error(404, 'Poster tidak ditemukan');
	return {
		poster,
		template,
		products: await locals.withWorkspace(listPriceableProducts)
	};
};

export const actions: Actions = {
	ubah: (event) =>
		handlePosterForm(event, 'poster.update_slots', (data) => ({
			posterId: event.params.id,
			version: Number(data.get('version'))
		})),
	setujui: (event) =>
		handleUserForm(event, 'poster.approve', ({ version }) => ({
			posterId: event.params.id,
			version: Number(version)
		}))
};
