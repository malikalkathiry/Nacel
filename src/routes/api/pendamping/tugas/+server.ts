import { json } from '@sveltejs/kit';
import { config } from '#lib/server/config.js';
import { handleCompanionTaskRequest } from '#lib/server/medsos/companion.js';
import type { RequestHandler } from './$types';

const noStore = { 'Cache-Control': 'no-store' };

export const GET: RequestHandler = async ({ request, getClientAddress }) => {
	const result = await handleCompanionTaskRequest({
		request,
		clientIp: getClientAddress(),
		enabled: config.medsosBrowserEnabled,
		rateLimitPepper: config.rateLimitPepper,
		allowLocalhostForTest: false
	});
	return json(result.body, {
		status: result.status,
		headers: { ...noStore, ...(result.headers ?? {}) }
	});
};
