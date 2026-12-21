import { error, json } from '@sveltejs/kit';
import { chatState } from '#lib/server/agent/read.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, url }) => {
	const session = locals.session;
	if (!session) error(401);
	return json(
		await locals.withWorkspace((db) =>
			chatState(db, session.userId, url.searchParams.get('thread'))
		)
	);
};
