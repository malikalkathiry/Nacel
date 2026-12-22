import { error, json } from '@sveltejs/kit';
import { wakeWorker } from '#lib/server/agent/enqueue.js';
import { chatState } from '#lib/server/agent/read.js';
import { config } from '#lib/server/config.js';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ locals, url }) => {
	const session = locals.session;
	if (!session) error(401);
	const state = await locals.withWorkspace((db) =>
		chatState(db, session.userId, url.searchParams.get('thread'))
	);
	if (state.run?.status === 'antre') wakeWorker(config.workerWakeUrl);
	return json(state);
};
