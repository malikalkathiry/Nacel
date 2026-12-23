import { describe, expect, it, vi } from 'vitest';
import { listPosterUploads } from '../../src/lib/server/catalog/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { agentRuns } from '../../src/lib/server/db/schema.ts';
import { setAgentPaused } from '../../src/lib/server/gateway/service.ts';
import { actions as agenActions } from '../../src/routes/(app)/agen/+page.server.ts';
import { useDatabase } from '../support/database.ts';

vi.mock('../../src/lib/server/auth/gateway.ts', () => ({
	auth: { checkRateLimit: () => Promise.resolve({ allowed: true, retryAfter: 0 }) }
}));

const database = useDatabase();
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

async function tenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const send = (prompt: string, withPhoto = true) => {
		const body = new FormData();
		body.set('prompt', prompt);
		if (withPhoto) body.append('files', new File([new Uint8Array(png)], 'foto.png'));
		return agenActions.send({
			request: new Request('http://localhost/agen', { method: 'POST', body }),
			locals: {
				session: { userId: created.userId, workspaceId: created.workspaceId },
				withWorkspace: run
			}
		} as never) as Promise<{ queued?: boolean; status?: number; data?: { message: string } }>;
	};
	const setPaused = (paused: boolean) =>
		run((db) =>
			setAgentPaused(
				db,
				{ workspaceId: created.workspaceId, actor: { type: 'user', id: created.userId } },
				paused
			)
		);
	return { ...created, run, send, setPaused };
}

describe('kirim pesan agen dengan foto', () => {
	it('tidak meninggalkan foto di galeri Studio saat pesan ditolak, dan menyimpannya saat diterima', async () => {
		const t = await tenant('kirim-foto');
		await t.setPaused(true);

		const paused = await t.send('Buat poster dari foto ini');
		expect(paused.status).toBe(409);
		expect(paused.data?.message).toContain('dijeda');
		expect(await t.run((db) => listPosterUploads(db))).toHaveLength(0);
		expect(await t.run((db) => db.select().from(agentRuns))).toHaveLength(0);

		await t.setPaused(false);
		expect(await t.send('Buat poster dari foto ini')).toEqual({ queued: true });
		expect(await t.run((db) => listPosterUploads(db))).toHaveLength(1);
		const stored = await database.admin.query(
			'SELECT count(*)::int AS n FROM agent_attachments WHERE workspace_id = $1',
			[t.workspaceId]
		);
		expect(stored.rows).toEqual([{ n: 1 }]);

		const active = await t.send('Pesan kedua saat run masih jalan');
		expect(active.status).toBe(409);
		expect(active.data?.message).toContain('masih mengerjakan');
		expect(await t.run((db) => listPosterUploads(db))).toHaveLength(1);
	});

	it('menjaga galeri tenant lain tetap kosong', async () => {
		const a = await tenant('kirim-foto-A');
		const b = await tenant('kirim-foto-B');
		expect(await a.send('Foto dari A')).toEqual({ queued: true });
		expect(await a.run((db) => listPosterUploads(db))).toHaveLength(1);
		expect(await b.run((db) => listPosterUploads(db))).toHaveLength(0);
	});
});
