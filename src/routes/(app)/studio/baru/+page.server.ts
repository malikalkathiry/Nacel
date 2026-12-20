import { fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { resolve } from '$app/paths';
import { listPriceableProducts } from '#lib/server/catalog/read.js';
import { submitProposal } from '#lib/server/gateway/service.js';
import { handlePosterForm } from '#lib/server/studio/submit.js';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals }) => ({
	products: await locals.withWorkspace(listPriceableProducts)
});

export const actions: Actions = {
	buatKanvas: async ({ request, locals }) => {
		const data = await request.formData();
		const key = z.uuid().safeParse(data.get('idempotencyKey'));
		const session = locals.session;
		if (!key.success || !session) {
			return fail(400, { message: 'Permintaan tidak valid.' });
		}
		const str = (name: string) => {
			const val = data.get(name);
			return typeof val === 'string' ? val.trim() : '';
		};
		const width = Number(str('width') || 1080);
		const height = Number(str('height') || 1350);
		const templateKey = str('templateKey') || 'canvas-v1';
		const backgroundColor = str('backgroundColor') || '#F6F1E7';
		const title = str('title');

		const outcome = await locals.withWorkspace((db) =>
			submitProposal(
				db,
				{ workspaceId: session.workspaceId, actor: { type: 'user', id: session.userId } },
				{
					actionType: 'studio.create_design',
					params: { title, width, height, backgroundColor, templateKey },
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
			return fail(outcome.code === 'invalid_params' ? 400 : 409, {
				message: outcome.message,
				fields: outcome.fields
			});
		}
		if (outcome.kind === 'failed') {
			return fail(422, { message: outcome.proposal.error ?? 'Gagal membuat kanvas.' });
		}
		return fail(409, { message: 'Pembuatan kanvas belum selesai.' });
	},
	buat: (event) => handlePosterForm(event, 'poster.create_draft')
};
