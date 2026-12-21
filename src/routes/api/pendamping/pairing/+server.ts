import { json } from '@sveltejs/kit';
import { config } from '#lib/server/config.js';
import { handleCompanionPairingRequest } from '#lib/server/medsos/companion.js';
import type { RequestHandler } from './$types';

const noStore = { 'Cache-Control': 'no-store' };

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	const result = await handleCompanionPairingRequest({
		request,
		clientIp: getClientAddress(),
		enabled: config.medsosBrowserEnabled,
		rateLimitPepper: config.rateLimitPepper
	});
	return json(result.body, {
		status: result.status,
		headers: { ...noStore, ...(result.headers ?? {}) }
	});
};
