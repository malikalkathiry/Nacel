import { error } from '@sveltejs/kit';
import { z } from 'zod';
import { readPosterFile } from '#lib/server/catalog/read.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, params }) => {
	if (!locals.session || !z.uuid().safeParse(params.id).success)
		error(404, 'Berkas tidak ditemukan');
	const file = await locals.withWorkspace((db) => readPosterFile(db, params.id));
	if (!file) error(404, 'Berkas tidak ditemukan');
	return new Response(new Uint8Array(file.bytes), {
		headers: {
			'content-type': file.mime,
			'cache-control': 'private, max-age=300',
			'x-content-type-options': 'nosniff'
		}
	});
};
