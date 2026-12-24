import { timingSafeEqual } from 'node:crypto';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { config } from '#lib/server/config.js';
import { getPool } from '#lib/server/db/index.js';
import { ActionError } from '#lib/server/gateway/types.js';
import { applyMarketplaceOrder } from '#lib/server/marketplace/apply.js';
import type { ApplyInput } from '#lib/server/marketplace/types.js';
import type { RequestHandler } from './$types';

const bodySchema = z.object({
	workspaceId: z.uuid(),
	shopId: z.uuid(),
	eventId: z.uuid(),
	externalOrderId: z.string().nullable(),
	kind: z.enum(['pesanan', 'resi', 'pembatalan', 'pengembalian', 'lainnya']),
	trackingNumber: z.string().nullable(),
	order: z.unknown()
});

function authorized(provided: string | null): boolean {
	if (!provided) return false;
	const a = Buffer.from(provided, 'utf8');
	const b = Buffer.from(config.agentToolKey, 'utf8');
	return a.length === b.length && timingSafeEqual(a, b);
}

export const POST: RequestHandler = async ({ request }) => {
	if (!authorized(request.headers.get('x-nacel-tool-key'))) {
		return json({ ok: false, error: 'Unauthorized' }, { status: 401 });
	}
	const parsed = bodySchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) return json({ ok: false, error: 'Payload tidak valid' }, { status: 400 });
	try {
		const result = await applyMarketplaceOrder(getPool(), parsed.data as ApplyInput);
		return json({ ok: true, result });
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Gagal menerapkan pesanan marketplace';
		return json({ ok: false, error: message }, { status: err instanceof ActionError ? 409 : 500 });
	}
};
