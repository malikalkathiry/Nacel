import { json } from '@sveltejs/kit';
import { config } from '#lib/server/config.js';
import { handleBrowserSessionUploadRequest } from '#lib/server/medsos/browser.js';
import type { RequestHandler } from './$types';

const noStore = { 'Cache-Control': 'no-store' };

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	const result = await handleBrowserSessionUploadRequest({
		request,
		clientIp: getClientAddress(),
		enabled: config.medsosBrowserEnabled,
		rateLimitPepper: config.rateLimitPepper,
		keyRing: config.secretsKeyRing,
		allowLocalhostForTest: false
	});
	return json(result.body, {
		status: result.status,
		headers: { ...noStore, ...(result.headers ?? {}) }
	});
};
