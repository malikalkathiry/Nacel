import { json } from '@sveltejs/kit';
import { config } from '#lib/server/config.js';
import { getPool } from '#lib/server/db/index.js';
import { handleMcpHttpRequest } from '#lib/server/connections/mcp.js';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, getClientAddress }) => {
	const reply = await handleMcpHttpRequest(getPool(), {
		authorizationHeader: request.headers.get('authorization'),
		clientAddress: getClientAddress(),
		rateLimitPepper: config.rateLimitPepper,
		parseBody: () => request.json()
	});
	return json(reply.body, { status: reply.status, headers: reply.headers });
};
