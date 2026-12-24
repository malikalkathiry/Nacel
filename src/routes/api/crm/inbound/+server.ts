import { timingSafeEqual } from 'node:crypto';
import { json } from '@sveltejs/kit';
import { config } from '#lib/server/config.js';
import { getPool } from '#lib/server/db/index.js';
import { maxInboundBytes, receiveInbound } from '#lib/server/crm/inbound.js';
import type { RequestHandler } from './$types';

function authorized(provided: string | null) {
	const expected = config.crmInboundKey;
	if (!provided || !expected) return false;
	const a = Buffer.from(provided, 'utf8');
	const b = Buffer.from(expected, 'utf8');
	return a.length === b.length && timingSafeEqual(a, b);
}

export const POST: RequestHandler = async ({ request }) => {
	if (!config.crmInboundKey) {
		return json({ ok: false, error: 'Titik masuk CRM belum diaktifkan' }, { status: 503 });
	}
	if (!authorized(request.headers.get('x-nacel-crm-key'))) {
		return json({ ok: false, error: 'Unauthorized' }, { status: 401 });
	}
	const raw = await request.text();
	if (raw.length > maxInboundBytes) {
		return json({ ok: false, error: 'Payload terlalu besar' }, { status: 413 });
	}
	let payload: unknown;
	try {
		payload = JSON.parse(raw);
	} catch {
		return json({ ok: false, error: 'Payload tidak valid' }, { status: 400 });
	}
	const result = await receiveInbound(getPool(), payload);
	return json(result.body, { status: result.status });
};
