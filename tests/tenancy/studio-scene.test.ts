import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { posterFiles, posters } from '../../src/lib/server/db/schema.ts';
import {
	applyStudioOps,
	collectSceneFileIds,
	collectSceneProductIds,
	createDefaultScene,
	STUDIO_LIMITS,
	validateSceneImageTotals,
	validateStudioScene
} from '../../src/lib/studio/scene.ts';
import { useDatabase } from '../support/database.ts';
import { failureCode } from '../support/errors.ts';

const database = useDatabase();

const onePixelPng = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

async function setupTenant(label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	return { ...created, run };
}

describe('studio scene schema dan batas', () => {
	it('menerapkan semua operasi atomik dan memvalidasi batas kanvas, layer, font, warna, dan berkas', () => {
		const scene0 = createDefaultScene({ width: 1080, height: 1350, backgroundColor: '#F6F1E7' });
		expect(validateStudioScene(scene0)).toEqual({ ok: true, scene: scene0 });

		const textId = crypto.randomUUID();
		const shapeId = crypto.randomUUID();
		const imageId = crypto.randomUUID();
		const fileId = crypto.randomUUID();
		const productId = crypto.randomUUID();

		const applied = applyStudioOps(scene0, [
			{ op: 'set_canvas', width: 2160, height: 2160 },
			{ op: 'set_background', color: '#FFF7ED' },
			{
				op: 'add_layer',
				layer: {
					id: shapeId,
					type: 'shape',
					shape: 'rect',
					x: 40,
					y: 40,
					width: 400,
					height: 120,
					fill: '#DC2626',
					cornerRadius: 16
				}
			},
			{
				op: 'add_layer',
				layer: {
					id: textId,
					type: 'text',
					x: 80,
					y: 80,
					width: 600,
					height: 100,
					text: 'Diskon 30% Hari Ini',
					fontFamily: 'Plus Jakarta Sans',
					fontSize: 48,
					fontWeight: 700,
					fill: '#111827',
					align: 'center',
					productId
				}
			},
			{
				op: 'add_layer',
				index: 0,
				layer: {
					id: imageId,
					type: 'image',
					x: 0,
					y: 0,
					width: 1080,
					height: 700,
					fileId,
					fit: 'cover'
				}
			},
			{
				op: 'update_layer',
				layerId: textId,
				patch: { text: 'Promo Akhir Pekan', fontFamily: 'Bebas Neue', productId: null }
			},
			{ op: 'move_layer', layerId: shapeId, x: 100, y: 120, rotation: 5 },
			{ op: 'reorder_layer', layerId: textId, toIndex: 0 },
			{ op: 'delete_layer', layerId: shapeId }
		]);

		expect(applied.ok).toBe(true);
		if (!applied.ok) throw new Error(applied.error);
		expect(applied.scene.width).toBe(2160);
		expect(applied.scene.height).toBe(2160);
		expect(applied.scene.background.color).toBe('#FFF7ED');
		expect(applied.scene.layers.map((l) => l.id)).toEqual([textId, imageId]);
		expect(collectSceneFileIds(applied.scene)).toEqual([fileId]);
		expect(collectSceneProductIds(applied.scene)).toEqual([]);

		expect(applyStudioOps(scene0, [{ op: 'set_canvas', width: 511, height: 1080 }]).ok).toBe(false);
		expect(applyStudioOps(scene0, [{ op: 'set_canvas', width: 2161, height: 512 }]).ok).toBe(false);
		expect(
			applyStudioOps(scene0, [{ op: 'set_background', color: 'url(https://evil.test/x)' }]).ok
		).toBe(false);

		const unknownProp = validateStudioScene({
			...scene0,
			extraField: 'ditolak'
		});
		expect(unknownProp.ok).toBe(false);

		const badFont = applyStudioOps(scene0, [
			{
				op: 'add_layer',
				layer: {
					id: crypto.randomUUID(),
					type: 'text',
					x: 0,
					y: 0,
					width: 200,
					height: 50,
					text: 'Tes',
					fontFamily: 'Comic Sans MS',
					fontSize: 24,
					fill: '#000000'
				}
			}
		]);
		expect(badFont.ok).toBe(false);

		const longText = applyStudioOps(scene0, [
			{
				op: 'add_layer',
				layer: {
					id: crypto.randomUUID(),
					type: 'text',
					x: 0,
					y: 0,
					width: 200,
					height: 50,
					text: 'a'.repeat(STUDIO_LIMITS.maxTextLength + 1),
					fontFamily: 'Inter',
					fontSize: 24,
					fill: '#000000'
				}
			}
		]);
		expect(longText.ok).toBe(false);

		const nanMove = applyStudioOps(applied.scene, [
			{ op: 'move_layer', layerId: textId, x: Number.NaN, y: 10 }
		]);
		expect(nanMove.ok).toBe(false);

		const duplicateLayer = applyStudioOps(applied.scene, [
			{
				op: 'add_layer',
				layer: {
					id: textId,
					type: 'shape',
					shape: 'rect',
					x: 0,
					y: 0,
					width: 100,
					height: 100,
					fill: '#000000'
				}
			}
		]);
		expect(duplicateLayer.ok).toBe(false);

		const crossTypePatch = applyStudioOps(scene0, [
			{
				op: 'add_layer',
				layer: {
					id: shapeId,
					type: 'shape',
					shape: 'rect',
					x: 0,
					y: 0,
					width: 100,
					height: 100,
					fill: '#000000'
				}
			},
			{ op: 'update_layer', layerId: shapeId, patch: { text: 'salah tipe' } }
		]);
		expect(crossTypePatch.ok).toBe(false);

		const tooManyOps = Array.from({ length: STUDIO_LIMITS.maxOpsPerBatch + 1 }, () => ({
			op: 'set_background' as const,
			color: '#FFFFFF'
		}));
		expect(applyStudioOps(scene0, tooManyOps).ok).toBe(false);

		const layers100 = Array.from({ length: STUDIO_LIMITS.maxLayers }, () => ({
			id: crypto.randomUUID(),
			type: 'shape' as const,
			shape: 'rect' as const,
			x: 0,
			y: 0,
			width: 10,
			height: 10,
			fill: '#000000',
			rotation: 0,
			opacity: 1,
			locked: false,
			visible: true,
			stroke: null,
			strokeWidth: 0,
			cornerRadius: 0
		}));
		const scene100 = { ...scene0, layers: layers100 };
		expect(validateStudioScene(scene100).ok).toBe(true);
		expect(
			applyStudioOps(scene100, [
				{
					op: 'add_layer',
					layer: {
						id: crypto.randomUUID(),
						type: 'shape',
						shape: 'rect',
						x: 0,
						y: 0,
						width: 10,
						height: 10,
						fill: '#000000'
					}
				}
			]).ok
		).toBe(false);
	});

	it('memaksakan batas ukuran gambar per berkas (2 MB) dan total per desain (10 MB)', () => {
		const fIds = Array.from({ length: 6 }, () => crypto.randomUUID());
		const base = createDefaultScene();
		const res = applyStudioOps(
			base,
			fIds.map((fileId, idx) => ({
				op: 'add_layer' as const,
				layer: {
					id: crypto.randomUUID(),
					type: 'image' as const,
					x: idx * 10,
					y: 0,
					width: 100,
					height: 100,
					fileId
				}
			}))
		);
		expect(res.ok).toBe(true);
		if (!res.ok) throw new Error(res.error);

		const overTotalMap = new Map(
			fIds.map((id) => [id, { sizeBytes: 2_000_000, mime: 'image/png' }])
		);
		expect(validateSceneImageTotals(res.scene, overTotalMap).ok).toBe(false);

		const okMap = new Map(
			fIds.map((id, idx) => [id, { sizeBytes: idx < 5 ? 2_000_000 : 400_000, mime: 'image/png' }])
		);
		expect(validateSceneImageTotals(res.scene, okMap)).toEqual({ ok: true });

		const svgMap = new Map([[fIds[0], { sizeBytes: 1000, mime: 'image/svg+xml' }]]);
		expect(validateSceneImageTotals(res.scene, svgMap).ok).toBe(false);

		const missingMap = new Map([[fIds[0], { sizeBytes: 1000, mime: 'image/png' }]]);
		expect(validateSceneImageTotals(res.scene, missingMap).ok).toBe(false);
	});
});

describe('migrasi 0033 posters.scene RLS, CHECK, dan perlindungan upload', () => {
	it('mengisolasi scene antar tenant, menegakkan CHECK 512 KB, dan melindungi upload referensi scene', async () => {
		const a = await setupTenant('scene-iso-a');
		const b = await setupTenant('scene-iso-b');

		const uploadId = await a.run(async (db) => {
			const res = await db.execute<{ id: string }>(
				sql`SELECT store_poster_upload('foto.png', 'image/png', ${onePixelPng}, 10) AS id`
			);
			return res.rows[0].id;
		});

		const sceneRes = applyStudioOps(createDefaultScene(), [
			{
				op: 'add_layer',
				layer: {
					id: crypto.randomUUID(),
					type: 'image',
					x: 0,
					y: 0,
					width: 500,
					height: 500,
					fileId: uploadId
				}
			}
		]);
		expect(sceneRes.ok).toBe(true);
		if (!sceneRes.ok) throw new Error(sceneRes.error);

		const [inserted] = await a.run((db) =>
			db
				.insert(posters)
				.values({
					workspaceId: a.workspaceId,
					title: 'Poster Scene A',
					templateKey: 'canvas-v1',
					slotValues: {},
					scene: sceneRes.scene,
					status: 'merender',
					createdByType: 'user',
					createdById: a.userId
				})
				.returning()
		);

		const [readA] = await a.run((db) =>
			db.select({ id: posters.id, scene: posters.scene }).from(posters)
		);
		expect(readA.scene).toEqual(sceneRes.scene);
		expect(await b.run((db) => db.select().from(posters))).toEqual([]);
		expect(await b.run((db) => db.select().from(posterFiles))).toEqual([]);

		const uploadBytes = await database.worker.query<{ mime: string; bytes: Buffer }>(
			'SELECT * FROM poster_upload_bytes($1, $2)',
			[inserted.id, uploadId]
		);
		expect(uploadBytes.rows).toHaveLength(1);
		expect(uploadBytes.rows[0].mime).toBe('image/png');

		await database.admin.query(
			"UPDATE poster_files SET created_at = now() - interval '2 hours' WHERE id = $1",
			[uploadId]
		);
		await database.worker.query('SELECT reap_stale_posters()');
		const filesAfterReap = await a.run((db) =>
			db.select({ id: posterFiles.id }).from(posterFiles).where(eq(posterFiles.id, uploadId))
		);
		expect(filesAfterReap).toHaveLength(1);

		const directUpdateErr = await failureCode(() =>
			a.run((db) =>
				db.execute(
					sql`UPDATE posters SET scene = ${JSON.stringify(sceneRes.scene)}::jsonb WHERE id = ${inserted.id}`
				)
			)
		);
		expect(directUpdateErr).toBe('42501');

		const whileRenderingRes = await a.run((db) =>
			db.execute<{ version: number | null }>(
				sql`SELECT update_poster_scene_draft(${inserted.id}, 1, ${JSON.stringify(sceneRes.scene)}::jsonb, NULL) AS version`
			)
		);
		expect(whileRenderingRes.rows[0]?.version).toBeNull();

		await database.admin.query("UPDATE posters SET status = 'siap' WHERE id = $1", [inserted.id]);

		const badArrayCheck = await failureCode(() =>
			a.run((db) =>
				db.execute(sql`SELECT update_poster_scene_draft(${inserted.id}, 1, '[]'::jsonb, NULL)`)
			)
		);
		expect(badArrayCheck).toBe('23514');

		const badLayersObj = JSON.stringify({
			schemaVersion: 1,
			width: 1080,
			height: 1350,
			background: { color: '#FFFFFF' },
			layers: { broken: true }
		});
		const badLayersCheck = await failureCode(() =>
			a.run((db) =>
				db.execute(
					sql`SELECT update_poster_scene_draft(${inserted.id}, 1, ${badLayersObj}::jsonb, NULL)`
				)
			)
		);
		expect(badLayersCheck).toBe('23514');

		const oversized = JSON.stringify({
			schemaVersion: 1,
			width: 1080,
			height: 1350,
			background: { color: '#FFFFFF' },
			layers: [{ id: crypto.randomUUID(), type: 'text', text: 'x'.repeat(530_000) }]
		});
		const oversizedErr = await failureCode(() =>
			a.run((db) =>
				db.execute(
					sql`SELECT update_poster_scene_draft(${inserted.id}, 1, ${oversized}::jsonb, NULL)`
				)
			)
		);
		expect(oversizedErr).toBe('23514');

		const staleVersionRes = await a.run((db) =>
			db.execute<{ version: number | null }>(
				sql`SELECT update_poster_scene_draft(${inserted.id}, 99, ${JSON.stringify(sceneRes.scene)}::jsonb, NULL) AS version`
			)
		);
		expect(staleVersionRes.rows[0]?.version).toBeNull();

		const crossTenantRes = await b.run((db) =>
			db.execute<{ version: number | null }>(
				sql`SELECT update_poster_scene_draft(${inserted.id}, 1, ${JSON.stringify(sceneRes.scene)}::jsonb, NULL) AS version`
			)
		);
		expect(crossTenantRes.rows[0]?.version).toBeNull();

		const validUpdateRes = await a.run((db) =>
			db.execute<{ version: number | null }>(
				sql`SELECT update_poster_scene_draft(${inserted.id}, 1, ${JSON.stringify(sceneRes.scene)}::jsonb, 'Judul Baru') AS version`
			)
		);
		expect(validUpdateRes.rows[0]?.version).toBe(2);
		const afterDraftUpdate = await a.run((db) =>
			db
				.select({ status: posters.status, renderFileId: posters.renderFileId })
				.from(posters)
				.where(eq(posters.id, inserted.id))
		);
		expect(afterDraftUpdate[0]).toEqual({ status: 'draf', renderFileId: null });

		const deletePosterErr = await failureCode(() =>
			a.run((db) => db.delete(posters).where(eq(posters.id, inserted.id)))
		);
		expect(deletePosterErr).toBe('42501');
	});

	it('mendukung label opsional pada bentuk (add_layer, update_layer set dan hapus null) serta kompatibel dengan scene lama', () => {
		const scene0 = createDefaultScene();
		const shapeId = crypto.randomUUID();
		const added = applyStudioOps(scene0, [
			{
				op: 'add_layer',
				layer: {
					id: shapeId,
					type: 'shape',
					shape: 'rect',
					x: 100,
					y: 100,
					width: 300,
					height: 120,
					fill: '#B3261E',
					label: 'DISKON 30%',
					labelFontFamily: 'Montserrat',
					labelFontSize: 32,
					labelColor: '#FFFFFF'
				}
			}
		]);
		expect(added.ok).toBe(true);
		if (!added.ok) return;
		const shapeLayer = added.scene.layers[0];
		expect(shapeLayer.type === 'shape' ? shapeLayer.label : undefined).toBe('DISKON 30%');

		const cleared = applyStudioOps(added.scene, [
			{
				op: 'update_layer',
				layerId: shapeId,
				patch: { label: null, labelFontSize: null, labelColor: null }
			}
		]);
		expect(cleared.ok).toBe(true);
		if (!cleared.ok) return;
		const clearedLayer = cleared.scene.layers[0];
		expect(clearedLayer.type === 'shape' ? clearedLayer.label : 'unexpected').toBeUndefined();

		const badLabel = applyStudioOps(added.scene, [
			{
				op: 'update_layer',
				layerId: shapeId,
				patch: { label: 'X'.repeat(STUDIO_LIMITS.maxTextLength + 1) }
			}
		]);
		expect(badLabel.ok).toBe(false);
	});
});
