import { config } from '#lib/server/config.js';
import { listPosters } from '#lib/server/catalog/read.js';
import { handlePosterDeleteAction } from '#lib/server/studio/submit.js';
import { hasSecret } from '#lib/server/vault/index.js';
import { aspectOf, findTemplate } from '#lib/studio/templates.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, depends }) => {
	depends('studio:daftar');
	const workspaceId = locals.session!.workspaceId;
	const { posters, canvaConnected, figmaConnected } = await locals.withWorkspace(async (db) => ({
		posters: await listPosters(db),
		canvaConnected: await hasSecret(db, { workspaceId, kind: 'studio_canva_composio' }),
		figmaConnected: await hasSecret(db, { workspaceId, kind: 'studio_figma_composio' })
	}));
	return {
		canvaConnected,
		figmaConnected,
		composioCanvaConfigured: config.composioCanvaConfigured,
		composioFigmaConfigured: config.composioFigmaConfigured,
		composioApiConfigured: config.composioApiConfigured,
		posters: posters.map((poster) => ({
			...poster,
			templateName:
				(poster.slotValues as Record<string, unknown> | null)?.source === 'canva'
					? 'Canva'
					: (poster.slotValues as Record<string, unknown> | null)?.source === 'figma'
						? 'Figma'
						: (poster.slotValues as Record<string, unknown> | null)?.source === 'upload'
							? 'Unggahan'
							: poster.sceneWidth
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
