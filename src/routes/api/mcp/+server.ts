import { json } from '@sveltejs/kit';
import { getPool } from '#lib/server/db/index.js';
import { authenticateMcpBearer, handleMcpRpcRequest } from '#lib/server/connections/mcp.js';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
	const pool = getPool();
	const auth = await authenticateMcpBearer(pool, request.headers.get('authorization'));
	if (!auth) {
		return json(
			{
				jsonrpc: '2.0',
				id: null,
				error: { code: -32000, message: 'Token MCP tidak valid atau sudah dicabut.' }
			},
			{ status: 401 }
		);
	}

	let rawBody: unknown;
	try {
		rawBody = await request.json();
	} catch {
		return json(
			{
				jsonrpc: '2.0',
				id: null,
				error: { code: -32700, message: 'Body JSON tidak valid.' }
			},
			{ status: 400 }
		);
	}

	const reply = await handleMcpRpcRequest(pool, auth, rawBody);
	return json(reply.body, { status: reply.status });
};
