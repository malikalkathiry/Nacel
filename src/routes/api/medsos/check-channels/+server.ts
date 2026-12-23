import { timingSafeEqual } from 'node:crypto';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import { config } from '#lib/server/config.js';
import { withWorkspaceAsSystem } from '#lib/server/db/context.js';
import { getPool } from '#lib/server/db/index.js';
import { checkWorkspaceChannelHealth } from '#lib/server/medsos/oauth.js';
import type { RequestHandler } from './$types';

const bodySchema = z.object({ workspaceId: z.uuid() });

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
	if (!parsed.success) {
		return json({ ok: false, error: 'Payload tidak valid' }, { status: 400 });
	}

	const { workspaceId } = parsed.data;
	try {
		const result = await checkWorkspaceChannelHealth(
			(work) => withWorkspaceAsSystem(getPool(), workspaceId, work),
			config.oauthEnv,
			workspaceId
		);
		return json({ ok: true, ...result });
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Gagal memeriksa kanal';
		return json({ ok: false, error: message }, { status: 500 });
	}
};
