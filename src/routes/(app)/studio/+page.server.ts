import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { resolve } from '$app/paths';
import { config } from '#lib/server/config.js';
import { listPosters, listPosterUploads } from '#lib/server/catalog/read.js';
import { submitProposal } from '#lib/server/gateway/service.js';
import { handlePosterDeleteAction } from '#lib/server/studio/submit.js';
import { hasSecret } from '#lib/server/vault/index.js';
import { createPhotoScene } from '#lib/studio/scene.js';
import { aspectOf, findTemplate } from '#lib/studio/templates.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, depends }) => {
	depends('studio:daftar');
	const workspaceId = locals.session!.workspaceId;
	const { posters, uploads, canvaConnected, figmaConnected } = await locals.withWorkspace(
		async (db) => ({
			posters: await listPosters(db),
			uploads: await listPosterUploads(db),
			canvaConnected: await hasSecret(db, { workspaceId, kind: 'studio_canva_composio' }),
			figmaConnected: await hasSecret(db, { workspaceId, kind: 'studio_figma_composio' })
		})
	);
	return {
		canvaConnected,
		figmaConnected,
		composioCanvaConfigured: config.composioCanvaConfigured,
		composioFigmaConfigured: config.composioFigmaConfigured,
		composioApiConfigured: config.composioApiConfigured,
		uploads,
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
	hapus: (event) => handlePosterDeleteAction(event),
	dariFoto: async ({ request, locals }) => {
		const data = await request.formData();
		const key = z.uuid().safeParse(data.get('idempotencyKey'));
		const fileId = z.uuid().safeParse(data.get('fileId'));
		const rawTitle = data.get('title');
		const session = locals.session;
		if (!key.success || !fileId.success || !session) {
			return fail(400, { message: 'Permintaan tidak valid.' });
		}
		const title =
			typeof rawTitle === 'string' && rawTitle.trim()
				? rawTitle.trim().slice(0, 120)
				: 'Poster dari foto';
		const scene = createPhotoScene(fileId.data);
		const outcome = await locals.withWorkspace((db) =>
			submitProposal(
				db,
				{ workspaceId: session.workspaceId, actor: { type: 'user', id: session.userId } },
				{
					actionType: 'studio.create_design',
					params: {
						title,
						width: scene.width,
						height: scene.height,
						ops: [{ op: 'replace_scene', scene }]
					},
					idempotencyKey: key.data,
					mode: 'direct'
				}
			)
		);
		if (outcome.kind === 'executed') {
			const result = outcome.proposal.result as { entityId: string };
			redirect(303, resolve('/(app)/studio/[id]', { id: result.entityId }));
		}
		if (outcome.kind === 'rejected') {
			return fail(outcome.code === 'invalid_params' ? 400 : 409, { message: outcome.message });
		}
		if (outcome.kind === 'failed') {
			return fail(422, { message: outcome.proposal.error ?? 'Gagal membuat poster dari foto.' });
		}
		return fail(409, { message: 'Pembuatan poster dari foto belum selesai.' });
	}
};
