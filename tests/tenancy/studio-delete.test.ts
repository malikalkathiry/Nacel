import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { enqueueRun } from '../../src/lib/server/agent/enqueue.ts';
import { runTool, type ToolName } from '../../src/lib/server/agent/tools.ts';
import { getPoster, listPosters } from '../../src/lib/server/catalog/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import {
	posterFiles,
	proposals,
	socialChannels,
	socialPosts
} from '../../src/lib/server/db/schema.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { decideAndExecute, submitProposal } from '../../src/lib/server/gateway/service.ts';
import { actions as listActions } from '../../src/routes/(app)/studio/+page.server.ts';
import { actions as detailActions } from '../../src/routes/(app)/studio/[id]/+page.server.ts';
import { useDatabase } from '../support/database.ts';
import { pgCode } from '../support/errors.ts';

const database = useDatabase();

const onePixelPng = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

const secondPng = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAEklEQVR42mP8z8BQz0BFwAIAAYcBBA/9X94AAAAASUVORK5CYII=',
	'base64'
);

function expectExecutedId(outcome: Awaited<ReturnType<typeof submitProposal>>) {
	if (outcome.kind !== 'executed') throw new Error(`Expected executed, got ${outcome.kind}`);
	const res = outcome.proposal.result as { entityId?: string } | null;
	if (!res?.entityId) throw new Error('Missing entityId');
	return { id: res.entityId, proposal: outcome.proposal };
}

async function setupTenant(label: string) {
	const created = await database.createTenant(label);
	const user = { type: 'user' as const, id: created.userId };
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const queued = await run((db) =>
		enqueueRun(db, {
			workspaceId: created.workspaceId,
			userId: created.userId,
			threadId: null,
			prompt: 'Hapus poster Studio',
			workspaceDailyLimit: 100,
			globalDailyLimit: 100000
		})
	);
	if (!queued.ok) throw new Error('enqueue gagal');

	return {
		...created,
		user,
		runId: queued.runId,
		run,
		tool: (name: ToolName, input: unknown) =>
			run((db) =>
				runTool(db, { workspaceId: created.workspaceId, runId: queued.runId }, name, input)
			),
		submitUser: (
			actionType: string,
			params: Record<string, unknown>,
			mode: 'direct' | 'propose' = 'direct'
		) =>
			run((db) =>
				submitProposal(
					db,
					{ workspaceId: created.workspaceId, actor: user },
					{ actionType, params, idempotencyKey: crypto.randomUUID(), mode }
				)
			)
	};
}

describe('studio hapus desain (R1/R2, keamanan DB, berkas yatim, alat agen)', () => {
	it('menghapus draf dan berkas yatim tanpa menyentuh foto unggahan yang masih dipakai poster lain', async () => {
		const a = await setupTenant('Del-A');
		const b = await setupTenant('Del-B');

		const exclusiveUploadId = await a.run(async (db) => {
			const res = await db.execute<{ id: string }>(
				sql`SELECT store_poster_upload('eksklusif.png', 'image/png', ${onePixelPng}, 30) AS id`
			);
			return res.rows[0].id;
		});
		const sharedUploadId = await a.run(async (db) => {
			const res = await db.execute<{ id: string }>(
				sql`SELECT store_poster_upload('bersama.png', 'image/png', ${secondPng}, 30) AS id`
			);
			return res.rows[0].id;
		});

		const p1Res = await a.submitUser('studio.create_design', {
			title: 'Poster Hapus Satu',
			width: 1080,
			height: 1080
		});
		const p1Id = expectExecutedId(p1Res).id;

		const p2Res = await a.submitUser('studio.create_design', {
			title: 'Poster Tetap Dua',
			width: 1080,
			height: 1080
		});
		const p2Id = expectExecutedId(p2Res).id;

		await a.submitUser('studio.apply_ops', {
			posterId: p1Id,
			expectedVersion: 1,
			ops: [
				{
					op: 'add_layer',
					layer: {
						id: crypto.randomUUID(),
						type: 'image',
						fileId: exclusiveUploadId,
						x: 50,
						y: 50,
						width: 300,
						height: 300,
						rotation: 0,
						opacity: 1,
						locked: false,
						visible: true
					}
				},
				{
					op: 'add_layer',
					layer: {
						id: crypto.randomUUID(),
						type: 'image',
						fileId: sharedUploadId,
						x: 400,
						y: 50,
						width: 300,
						height: 300,
						rotation: 0,
						opacity: 1,
						locked: false,
						visible: true
					}
				}
			]
		});

		await a.submitUser('studio.apply_ops', {
			posterId: p2Id,
			expectedVersion: 1,
			ops: [
				{
					op: 'add_layer',
					layer: {
						id: crypto.randomUUID(),
						type: 'image',
						fileId: sharedUploadId,
						x: 50,
						y: 50,
						width: 300,
						height: 300,
						rotation: 0,
						opacity: 1,
						locked: false,
						visible: true
					}
				}
			]
		});

		const queuedP1 = await a.submitUser('studio.render', {
			posterId: p1Id,
			expectedVersion: 2
		});
		expect(queuedP1.kind).toBe('executed');

		const claimed = await database.worker.query<{ version: number }>(
			`SELECT version FROM claim_poster_render($1, 'test-worker')`,
			[p1Id]
		);
		expect(claimed.rows[0].version).toBe(3);

		const busyFail = await a.submitUser('studio.delete_design', {
			posterId: p1Id,
			expectedVersion: 3
		});
		expect(busyFail.kind).toBe('failed');

		await database.worker.query(
			`SELECT finish_poster_render($1, 3, 'test-worker', $2, '{}'::jsonb)`,
			[p1Id, onePixelPng]
		);
		const readyP1 = await a.run((db) => getPoster(db, p1Id));
		expect(readyP1?.status).toBe('siap');
		const renderFileId = readyP1?.renderFileId ?? null;
		expect(renderFileId).toBeTruthy();

		const crossDel = await b.submitUser('studio.delete_design', {
			posterId: p1Id,
			expectedVersion: 3
		});
		expect(crossDel.kind).toBe('rejected');

		await expect(
			a.run((db) => db.execute(sql`DELETE FROM posters WHERE id = ${p1Id}`))
		).rejects.toSatisfy((err: unknown) => pgCode(err) === '42501');

		const staleDel = await a.submitUser('studio.delete_design', {
			posterId: p1Id,
			expectedVersion: 2
		});
		expect(staleDel.kind).toBe('failed');

		const deleted = await a.submitUser('studio.delete_design', {
			posterId: p1Id,
			expectedVersion: 3
		});
		expect(expectExecutedId(deleted).proposal.riskClass).toBe('R1');

		expect(await a.run((db) => getPoster(db, p1Id))).toBeNull();
		const list = await a.run(listPosters);
		expect(list.map((p) => p.id)).toEqual([p2Id]);

		const filesLeft = await a.run((db) => db.select({ id: posterFiles.id }).from(posterFiles));
		const fileIds = filesLeft.map((f) => f.id);
		expect(fileIds).not.toContain(renderFileId);
		expect(fileIds).not.toContain(exclusiveUploadId);
		expect(fileIds).toContain(sharedUploadId);

		const auditOk = await a.run(verifyAuditChain);
		expect(auditOk.valid).toBe(true);
	});

	it('memakai R2 untuk poster disetujui, tautan Medsos terjadwal, serta selalu R2 untuk agen', async () => {
		const a = await setupTenant('Del-R2');

		const drafRes = await a.submitUser('studio.create_design', { title: 'Draf Agen' });
		const drafId = expectExecutedId(drafRes).id;

		const agentProposal = await a.tool('studio_delete_design', {
			posterId: drafId,
			expectedVersion: 1
		});
		if (!agentProposal.ok) throw new Error(agentProposal.error);
		const propId = (agentProposal.data as { proposalId: string; status: string }).proposalId;
		expect((agentProposal.data as { status: string }).status).toBe('menunggu');
		const [propRow] = await a.run((db) =>
			db.select().from(proposals).where(eq(proposals.id, propId))
		);
		expect(propRow.riskClass).toBe('R2');
		expect(await a.run((db) => getPoster(db, drafId))).not.toBeNull();

		const approved = await decideAndExecute(
			a.run,
			{ workspaceId: a.workspaceId, actor: a.user },
			{
				proposalId: propRow.id,
				decision: 'setuju',
				payloadHash: propRow.payloadHash
			}
		);
		expect(approved.kind).toBe('executed');
		expect(await a.run((db) => getPoster(db, drafId))).toBeNull();

		const sRes = await a.submitUser('studio.create_design', { title: 'Poster Jadwal' });
		const sId = expectExecutedId(sRes).id;
		expect((await a.submitUser('studio.render', { posterId: sId, expectedVersion: 1 })).kind).toBe(
			'executed'
		);
		await database.worker.query(`SELECT claim_poster_render($1, 'test-worker')`, [sId]);
		await database.worker.query(
			`SELECT finish_poster_render($1, 2, 'test-worker', $2, '{}'::jsonb)`,
			[sId, onePixelPng]
		);
		await a.run(async (db) => {
			const [ch] = await db
				.insert(socialChannels)
				.values({
					workspaceId: a.workspaceId,
					platform: 'instagram',
					displayName: 'IG Toko',
					handle: 'tokokami',
					pageName: 'Toko Kami',
					status: 'aktif'
				})
				.returning({ id: socialChannels.id });
			const [sp] = await db
				.insert(socialPosts)
				.values({
					workspaceId: a.workspaceId,
					title: 'Promo Akhir Pekan',
					caption: 'Cek promo baru',
					posterId: sId,
					scheduledAt: new Date(Date.now() + 86400_000),
					status: 'terjadwal'
				})
				.returning({ id: socialPosts.id });
			expect(ch.id).toBeTruthy();
			expect(sp.id).toBeTruthy();
		});

		const propScheduled = await a.submitUser(
			'studio.delete_design',
			{ posterId: sId, expectedVersion: 2 },
			'propose'
		);
		if (propScheduled.kind !== 'pending') {
			throw new Error(`Expected pending, got ${propScheduled.kind}`);
		}
		expect(propScheduled.proposal.riskClass).toBe('R2');
		expect(propScheduled.proposal.impacts.join(' ')).toContain('terjadwal');

		const directDel = await a.submitUser(
			'studio.delete_design',
			{ posterId: sId, expectedVersion: 2 },
			'direct'
		);
		expect(directDel.kind).toBe('executed');
		expect(await a.run((db) => getPoster(db, sId))).toBeNull();
		const [postAfter] = await a.run((db) => db.select().from(socialPosts));
		expect(postAfter.posterId).toBeNull();

		const fRes = await a.submitUser('studio.create_design', { title: 'Hapus Lewat Form' });
		const fId = expectExecutedId(fRes).id;
		const fdList = new FormData();
		fdList.set('idempotencyKey', crypto.randomUUID());
		fdList.set('posterId', fId);
		fdList.set('expectedVersion', '1');
		const listRes = await listActions.hapus({
			request: new Request('http://localhost/studio?/hapus', { method: 'POST', body: fdList }),
			locals: {
				session: { userId: a.userId, workspaceId: a.workspaceId },
				secureCookies: false,
				withWorkspace: a.run
			}
		} as Parameters<typeof listActions.hapus>[0]);
		expect((listRes as { done?: string }).done).toContain('Hapus desain');

		const d2Res = await a.submitUser('studio.create_design', { title: 'Hapus Detail' });
		const d2Id = expectExecutedId(d2Res).id;
		const fdDet = new FormData();
		fdDet.set('idempotencyKey', crypto.randomUUID());
		fdDet.set('expectedVersion', '1');
		const detRes = await detailActions.hapus({
			params: { id: d2Id },
			request: new Request(`http://localhost/studio/${d2Id}?/hapus`, {
				method: 'POST',
				body: fdDet
			}),
			locals: {
				session: { userId: a.userId, workspaceId: a.workspaceId },
				secureCookies: false,
				withWorkspace: a.run
			}
		} as Parameters<typeof detailActions.hapus>[0]);
		expect((detRes as { done?: string }).done).toContain('Hapus desain');
	});
});
