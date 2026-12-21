import { listPosters } from '#lib/server/catalog/read.js';
import { handlePosterDeleteAction } from '#lib/server/studio/submit.js';
import { aspectOf, findTemplate } from '#lib/studio/templates.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, depends }) => {
	depends('studio:daftar');
	const posters = await locals.withWorkspace(listPosters);
	return {
		posters: posters.map((poster) => ({
			...poster,
			templateName: poster.sceneWidth
				? `Kanvas ${poster.sceneWidth}×${poster.sceneHeight}`
				: (findTemplate(poster.templateKey)?.name ?? poster.templateKey),
			aspect:
				poster.sceneWidth && poster.sceneHeight
					? `${poster.sceneWidth} / ${poster.sceneHeight}`
					: aspectOf(poster.templateKey)
		}))
	};
};

export const actions: Actions = {
	hapus: (event) => handlePosterDeleteAction(event)
};
