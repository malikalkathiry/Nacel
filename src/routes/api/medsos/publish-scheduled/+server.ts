import { timingSafeEqual } from 'node:crypto';
import { json } from '@sveltejs/kit';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { config } from '#lib/server/config.js';
import { withWorkspaceAsSystem } from '#lib/server/db/context.js';
import { getPool } from '#lib/server/db/index.js';
import { socialPosts } from '#lib/server/db/schema.js';
import { publishSocialPost } from '#lib/server/medsos/publish.js';
import type { RequestHandler } from './$types';

const bodySchema = z.object({
	workspaceId: z.uuid(),
	postId: z.uuid()
});

function authorized(provided: string | null): boolean {
	if (!provided) return false;
	const a = Buffer.from(provided, 'utf8');
	const b = Buffer.from(config.agentToolKey, 'utf8');
	return a.length === b.length && timingSafeEqual(a, b);
}

export const POST: RequestHandler = async ({ request, url }) => {
	if (!authorized(request.headers.get('x-nacel-tool-key'))) {
		return json({ ok: false, error: 'Unauthorized' }, { status: 401 });
	}

	const parsed = bodySchema.safeParse(await request.json().catch(() => null));
	if (!parsed.success) {
		return json({ ok: false, error: 'Payload tidak valid' }, { status: 400 });
	}

	const { workspaceId, postId } = parsed.data;
	try {
		const outcome = await withWorkspaceAsSystem(getPool(), workspaceId, (db) =>
			publishSocialPost(db, { workspaceId, postId, publicOrigin: url.origin })
		);
		return json({ ok: true, results: outcome.results });
	} catch (err) {
		const message = err instanceof Error ? err.message : 'Gagal menerbitkan posting terjadwal';
		await withWorkspaceAsSystem(getPool(), workspaceId, (db) =>
			db
				.update(socialPosts)
				.set({
					status: 'gagal',
					errorReason: message.slice(0, 240),
					version: sql`${socialPosts.version} + 1`,
					updatedAt: sql`now()`
				})
				.where(and(eq(socialPosts.workspaceId, workspaceId), eq(socialPosts.id, postId)))
		).catch(() => {});
		return json({ ok: false, error: message }, { status: 422 });
	}
};
