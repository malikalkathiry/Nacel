import { timingSafeEqual } from 'node:crypto';
import { json } from '@sveltejs/kit';
import { agentTools } from '#lib/server/agent/gateway.js';
import { config } from '#lib/server/config.js';
import type { RequestHandler } from './$types';

const maxBodyBytes = 32 * 1024;

function sameKey(provided: string | null) {
	if (!provided) return false;
	const expected = Buffer.from(config.agentToolKey);
	const actual = Buffer.from(provided);
	return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export const POST: RequestHandler = async ({ request, params }) => {
	if (!config.agentEnabled) return json({ ok: false, error: 'Agen dimatikan.' }, { status: 503 });
	if (!sameKey(request.headers.get('x-nacel-tool-key'))) {
		return json({ ok: false, error: 'Kunci tool tidak valid.' }, { status: 401 });
	}
	const length = Number(request.headers.get('content-length') ?? '0');
	if (length > maxBodyBytes)
		return json({ ok: false, error: 'Isi terlalu besar.' }, { status: 413 });
	const raw = await request.text();
	if (Buffer.byteLength(raw) > maxBodyBytes) {
		return json({ ok: false, error: 'Isi terlalu besar.' }, { status: 413 });
	}
	let body: unknown = {};
	if (raw) {
		try {
			body = JSON.parse(raw);
		} catch {
			return json({ ok: false, error: 'JSON tidak valid.' }, { status: 400 });
		}
	}
	const bearer = request.headers.get('authorization')?.match(/^Bearer (\S+)$/)?.[1] ?? null;
	const result = await agentTools.call({ token: bearer, tool: params.tool, body });
	return json(result.body, { status: result.status });
};
