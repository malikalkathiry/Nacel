import { error } from '@sveltejs/kit';
import { readPosterFile } from '#lib/server/catalog/read.js';
import { withWorkspaceAsSystem } from '#lib/server/db/context.js';
import { getPool } from '#lib/server/db/index.js';
import { verifyMediaToken } from '#lib/server/medsos/publish.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ params }) => {
	const verified = verifyMediaToken(params.token);
	if (!verified) error(404, 'Berkas tidak ditemukan');

	const file = await withWorkspaceAsSystem(getPool(), verified.workspaceId, (db) =>
		readPosterFile(db, verified.fileId)
	);
	if (!file) error(404, 'Berkas tidak ditemukan');

	return new Response(new Uint8Array(file.bytes), {
		headers: {
			'content-type': file.mime,
			'cache-control': 'public, max-age=3600',
			'x-content-type-options': 'nosniff'
		}
	});
};
