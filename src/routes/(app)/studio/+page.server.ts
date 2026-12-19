import { listPosters } from '#lib/server/catalog/read.js';
import { aspectOf, findTemplate } from '#lib/studio/templates.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, depends }) => {
	depends('studio:daftar');
	const posters = await locals.withWorkspace(listPosters);
	return {
		posters: posters.map((poster) => ({
			...poster,
			templateName: findTemplate(poster.templateKey)?.name ?? poster.templateKey,
			aspect: aspectOf(poster.templateKey)
		}))
	};
};
