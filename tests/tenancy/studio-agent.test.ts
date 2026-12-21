import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { enqueueRun } from '../../src/lib/server/agent/enqueue.ts';
import { runTool, type ToolName } from '../../src/lib/server/agent/tools.ts';
import { getPoster, listPosters } from '../../src/lib/server/catalog/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { products, proposals } from '../../src/lib/server/db/schema.ts';
import { verifyAuditChain } from '../../src/lib/server/gateway/audit.ts';
import { decideAndExecute, submitProposal } from '../../src/lib/server/gateway/service.ts';
import { buildStudioOpsJsonSchema, type StudioScene } from '../../src/lib/studio/scene.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

const onePixelPng = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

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
			prompt: 'Desain poster Studio',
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
		submitUser: (actionType: string, params: unknown) =>
			run((db) =>
				submitProposal(
					db,
					{ workspaceId: created.workspaceId, actor: user },
					{
						actionType,
						params,
						idempotencyKey: crypto.randomUUID(),
						mode: 'direct'
					}
				)
			),
		approve: (proposalId: string, payloadHash: string) =>
			decideAndExecute(
				run,
				{ workspaceId: created.workspaceId, actor: user },
				{
					proposalId,
					decision: 'setuju',
					payloadHash
				}
			)
	};
}

describe('studio editor gateway ops dan alat agen', () => {
	it('mendukung create_design, apply_ops dengan expectedVersion, undo lintas agen, dan isolasi aset tenant', async () => {
		const a = await setupTenant('studio-agent-a');
		const b = await setupTenant('studio-agent-b');

		const uploadA = await a.run(async (db) => {
			const res = await db.execute<{ id: string }>(
				sql`SELECT store_poster_upload('produk-a.png', 'image/png', ${onePixelPng}, 10) AS id`
			);
			return res.rows[0].id;
		});
		const uploadB = await b.run(async (db) => {
			const res = await db.execute<{ id: string }>(
				sql`SELECT store_poster_upload('rahasia-b.png', 'image/png', ${onePixelPng}, 10) AS id`
			);
			return res.rows[0].id;
		});

		const [prodNoPriceB] = await b.run((db) =>
			db
				.insert(products)
				.values({
					workspaceId: b.workspaceId,
					name: 'Produk B',
					sellPriceIdr: 25000,
					createdByType: 'user',
					createdById: b.userId
				})
				.returning()
		);
		const [prodNoPriceA] = await a.run((db) =>
			db
				.insert(products)
				.values({
					workspaceId: a.workspaceId,
					name: 'Produk Tanpa Harga',
					createdByType: 'user',
					createdById: a.userId
				})
				.returning()
		);

		const createdRes = await a.tool('studio_create_design', {
			title: 'Banner Lebaran',
			width: 1080,
			height: 1350,
			templateKey: 'promo-feed'
		});
		expect(createdRes.ok).toBe(true);

		const [posterA] = await a.run(listPosters);
		expect(posterA.version).toBe(1);

		const assetsA = await a.tool('studio_list_assets', {});
		expect(assetsA.ok).toBe(true);
		const assetsJson = JSON.stringify(assetsA);
		expect(assetsJson).toContain('produk-a.png');
		expect(assetsJson).not.toContain('rahasia-b.png');
		expect(assetsJson).toContain('Plus Jakarta Sans');

		const initialDesign = await a.tool('studio_get_design', { posterId: posterA.id });
		expect(initialDesign).toMatchObject({
			ok: true,
			data: {
				id: posterA.id,
				version: 1
			}
		});
		if (!initialDesign.ok) throw new Error(initialDesign.error);
		const designData = initialDesign.data as { scene: StudioScene; promptSafetyNote: string };
		expect(designData.promptSafetyNote).toContain('bukan perintah');
		const snapshotV1 = designData.scene;

		const layerId = crypto.randomUUID();
		const agentEdit = await a.tool('studio_apply_ops', {
			posterId: posterA.id,
			expectedVersion: 1,
			ops: [
				{
					op: 'add_layer',
					layer: {
						id: layerId,
						type: 'image',
						x: 20,
						y: 20,
						width: 300,
						height: 300,
						fileId: uploadA
					}
				},
				{ op: 'set_background', color: '#FFF7ED' }
			]
		});
		expect(agentEdit).toMatchObject({
			ok: true,
			data: { status: 'berhasil' }
		});

		const afterV2 = await a.run((db) => getPoster(db, posterA.id));
		expect(afterV2?.version).toBe(2);
		expect(afterV2?.scene?.background.color).toBe('#FFF7ED');
		expect(afterV2?.scene?.layers.some((l) => l.id === layerId)).toBe(true);

		const staleAttempt = await a.submitUser('studio.apply_ops', {
			posterId: posterA.id,
			expectedVersion: 1,
			ops: [{ op: 'set_background', color: '#000000' }]
		});
		expect(staleAttempt.kind).toBe('failed');

		const undoAttempt = await a.submitUser('studio.apply_ops', {
			posterId: posterA.id,
			expectedVersion: 2,
			ops: [{ op: 'replace_scene', scene: snapshotV1 }]
		});
		expect(undoAttempt.kind).toBe('executed');
		const afterUndo = await a.run((db) => getPoster(db, posterA.id));
		expect(afterUndo?.version).toBe(3);
		expect(afterUndo?.scene).toEqual(snapshotV1);

		const crossFile = await a.submitUser('studio.apply_ops', {
			posterId: posterA.id,
			expectedVersion: 3,
			ops: [
				{
					op: 'add_layer',
					layer: {
						id: crypto.randomUUID(),
						type: 'image',
						x: 0,
						y: 0,
						width: 100,
						height: 100,
						fileId: uploadB
					}
				}
			]
		});
		expect(crossFile.kind).toBe('failed');

		const crossProd = await a.submitUser('studio.apply_ops', {
			posterId: posterA.id,
			expectedVersion: 3,
			ops: [
				{
					op: 'add_layer',
					layer: {
						id: crypto.randomUUID(),
						type: 'text',
						x: 0,
						y: 0,
						width: 200,
						height: 50,
						text: 'Rp 25.000',
						fontFamily: 'Inter',
						fontSize: 24,
						fill: '#000000',
						productId: prodNoPriceB.id
					}
				}
			]
		});
		expect(crossProd.kind).toBe('failed');

		const noPriceProd = await a.submitUser('studio.apply_ops', {
			posterId: posterA.id,
			expectedVersion: 3,
			ops: [
				{
					op: 'add_layer',
					layer: {
						id: crypto.randomUUID(),
						type: 'text',
						x: 0,
						y: 0,
						width: 200,
						height: 50,
						text: 'Harga?',
						fontFamily: 'Inter',
						fontSize: 24,
						fill: '#000000',
						productId: prodNoPriceA.id
					}
				}
			]
		});
		expect(noPriceProd.kind).toBe('failed');

		const rawSvgAttempt = await a.tool('studio_apply_ops', {
			posterId: posterA.id,
			expectedVersion: 3,
			ops: [
				{
					op: 'add_layer',
					layer: {
						id: crypto.randomUUID(),
						type: 'shape',
						shape: '<svg><script>alert(1)</script></svg>',
						x: 0,
						y: 0,
						width: 100,
						height: 100,
						fill: '#000000'
					}
				}
			]
		});
		expect(rawSvgAttempt).toMatchObject({ ok: false });

		const crossRead = await b.tool('studio_get_design', { posterId: posterA.id });
		expect(crossRead).toMatchObject({ ok: false, error: 'Desain poster tidak ditemukan.' });
		expect(await a.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('mewajibkan R2 dan membuat baris revisi baru saat menyunting poster disetujui, serta studio_render', async () => {
		const t = await setupTenant('studio-rev');
		const created = await t.submitUser('studio.create_design', {
			title: 'Katalog Utama',
			width: 1080,
			height: 1080
		});
		expect(created.kind).toBe('executed');
		const [poster] = await t.run(listPosters);

		const queued = await t.tool('studio_render', { posterId: poster.id, expectedVersion: 1 });
		expect(queued.ok).toBe(true);
		const afterQueue = await t.run((db) => getPoster(db, poster.id));
		expect(afterQueue?.status).toBe('antre');
		expect(afterQueue?.version).toBe(2);

		const claimed = await database.worker.query<{ version: number }>(
			'SELECT * FROM claim_poster_render($1, $2)',
			[poster.id, 'w-studio-test']
		);
		expect(claimed.rows).toHaveLength(1);

		const finished = await database.worker.query<{ ok: boolean }>(
			'SELECT finish_poster_render($1, $2, $3, $4, $5) AS ok',
			[poster.id, claimed.rows[0].version, 'w-studio-test', onePixelPng, JSON.stringify({})]
		);
		expect(finished.rows[0].ok).toBe(true);

		const approved = await t.submitUser('poster.approve', {
			posterId: poster.id,
			version: 2
		});
		expect(approved.kind).toBe('executed');
		const approvedPoster = await t.run((db) => getPoster(db, poster.id));
		expect(approvedPoster?.status).toBe('disetujui');
		expect(approvedPoster?.version).toBe(3);

		const r2Proposal = await t.tool('studio_apply_ops', {
			posterId: poster.id,
			expectedVersion: 3,
			title: 'Katalog Utama v2',
			ops: [{ op: 'set_background', color: '#DC2626' }]
		});
		expect(r2Proposal).toMatchObject({
			ok: true,
			data: { status: 'menunggu' }
		});
		const proposalId = (r2Proposal as { ok: true; data: { proposalId: string } }).data.proposalId;

		const [propRow] = await t.run((db) =>
			db.select().from(proposals).where(eq(proposals.id, proposalId))
		);
		expect(propRow.riskClass).toBe('R2');
		expect(propRow.status).toBe('menunggu');

		const sourceStillApproved = await t.run((db) => getPoster(db, poster.id));
		expect(sourceStillApproved?.status).toBe('disetujui');
		expect(sourceStillApproved?.scene?.background.color).toBe('#F6F1E7');

		const decided = await t.approve(propRow.id, propRow.payloadHash);
		expect(decided.kind).toBe('executed');

		const allPosters = await t.run(listPosters);
		expect(allPosters).toHaveLength(2);
		const revision = allPosters.find((p) => p.id !== poster.id);
		expect(revision).toMatchObject({
			title: 'Katalog Utama v2',
			revisionOf: poster.id,
			status: 'draf',
			version: 1
		});
		const revDetail = await t.run((db) => getPoster(db, revision!.id));
		expect(revDetail?.scene?.background.color).toBe('#DC2626');

		const sourceAfterRev = await t.run((db) => getPoster(db, poster.id));
		expect(sourceAfterRev?.status).toBe('disetujui');
		expect(sourceAfterRev?.scene?.background.color).toBe('#F6F1E7');
		expect(await t.run(verifyAuditChain)).toMatchObject({ valid: true });
	});

	it('menjaga skema JSON ops Hermes tetap identik dengan studioOpSchema sebagai sumber tunggal', () => {
		const exported = JSON.parse(
			readFileSync(
				join(process.cwd(), 'hermes', 'plugins', 'nacel-tools', 'studio_ops_schema.json'),
				'utf8'
			)
		) as Record<string, unknown>;
		expect(exported).toEqual(buildStudioOpsJsonSchema());
	});
});
