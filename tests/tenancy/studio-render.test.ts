import { eq, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { getPoster, readPosterFile } from '../../src/lib/server/catalog/read.ts';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { posters, products } from '../../src/lib/server/db/schema.ts';
import { submitProposal } from '../../src/lib/server/gateway/service.ts';
import {
	STUDIO_FONT_NAMES,
	STUDIO_LIMITS,
	STUDIO_SHAPE_TYPES,
	createStarterScene,
	type StudioScene,
	type StudioTextLayer
} from '../../src/lib/studio/scene.ts';
import {
	KonvaRenderError,
	registerStudioFonts,
	renderSceneToPng
} from '../../worker/konva-render.ts';
import { executeRender } from '../../worker/render.ts';
import { useDatabase } from '../support/database.ts';

const database = useDatabase();

const onePixelPng = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64'
);

function pngDimensions(buf: Buffer) {
	return {
		magic: buf.subarray(0, 8).toString('hex'),
		width: buf.readUInt32BE(16),
		height: buf.readUInt32BE(20)
	};
}

async function setupTenant(label: string) {
	const created = await database.createTenant(label);
	const user = { type: 'user' as const, id: created.userId };
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const submitRaw = (actionType: string, params: unknown) =>
		run((db) =>
			submitProposal(
				db,
				{ workspaceId: created.workspaceId, actor: user },
				{ actionType, params, idempotencyKey: crypto.randomUUID(), mode: 'direct' }
			)
		);
	return {
		...created,
		user,
		run,
		submitRaw,
		submit: async (actionType: string, params: unknown) => {
			const outcome = await submitRaw(actionType, params);
			if (outcome.kind !== 'executed') {
				throw new Error(`submit ${actionType} gagal: ${outcome.kind}`);
			}
			return outcome.proposal.result as { entityId: string };
		}
	};
}

describe('worker/konva-render Node renderer dan font OFL', () => {
	it('mendaftarkan semua 10 font OFL dari static/fonts/ dan gagal jelas bila berkas font hilang', () => {
		const loaded = registerStudioFonts();
		expect([...loaded].sort()).toEqual([...STUDIO_FONT_NAMES].sort());
		expect(() => registerStudioFonts('/tmp/direktori-font-tidak-ada')).toThrow(KonvaRenderError);
	});

	it('merender PNG tepat ukuran kanvas dengan semua bentuk, font, dan gambar tersemat', async () => {
		const imgId = crypto.randomUUID();
		const starter = createStarterScene('promo-feed', { title: 'Kopi Susu Arena' });
		const shapeLayers = STUDIO_SHAPE_TYPES.map((shape, idx) => ({
			id: crypto.randomUUID(),
			type: 'shape' as const,
			shape,
			x: 40 + (idx % 4) * 240,
			y: 40 + Math.floor(idx / 4) * 140,
			width: 180,
			height: 90,
			rotation: idx === 0 ? 5 : 0,
			opacity: 0.95,
			locked: false,
			visible: true,
			fill: '#B3261E',
			stroke: '#1B1B1B',
			strokeWidth: 2,
			cornerRadius: 16,
			sides: shape === 'polygon' ? 5 : undefined
		}));

		const fontLayers: StudioTextLayer[] = STUDIO_FONT_NAMES.map((fontFamily, idx) => ({
			id: crypto.randomUUID(),
			type: 'text' as const,
			x: 40,
			y: 520 + idx * 70,
			width: 980,
			height: 60,
			rotation: 0,
			opacity: 1,
			locked: false,
			visible: true,
			text: `Contoh ${fontFamily}`,
			fontFamily,
			fontSize: 32,
			fontWeight: idx % 2 === 0 ? 400 : 700,
			fill: '#1B1B1B',
			align: 'left' as const,
			lineHeight: 1.2,
			letterSpacing: 0
		}));

		const scene: StudioScene = {
			...starter,
			width: 1080,
			height: 1350,
			layers: [
				{
					id: crypto.randomUUID(),
					type: 'image',
					x: 40,
					y: 1200,
					width: 120,
					height: 120,
					rotation: 0,
					opacity: 1,
					locked: false,
					visible: true,
					fileId: imgId,
					fit: 'cover',
					cornerRadius: 20
				},
				{
					id: crypto.randomUUID(),
					type: 'image',
					x: 200,
					y: 1200,
					width: 120,
					height: 120,
					rotation: 0,
					opacity: 1,
					locked: false,
					visible: true,
					fileId: imgId,
					fit: 'contain',
					cornerRadius: 0
				},
				...shapeLayers,
				...fontLayers
			]
		};

		const png = await renderSceneToPng(scene, {
			images: new Map([[imgId, { mime: 'image/png', bytes: onePixelPng }]])
		});
		expect(pngDimensions(png)).toEqual({
			magic: '89504e470d0a1a0a',
			width: 1080,
			height: 1350
		});

		const customPng = await renderSceneToPng(
			createStarterScene('canvas-v1', { width: 720, height: 1280 }),
			{}
		);
		expect(pngDimensions(customPng)).toEqual({
			magic: '89504e470d0a1a0a',
			width: 720,
			height: 1280
		});
	});

	it('memaksakan ulang batas piksel, layer, magic gambar, ukuran gambar, dan timeout di worker', async () => {
		const tooBig = {
			...createStarterScene('canvas-v1', { width: 2160, height: 2160 }),
			width: 2160,
			height: 2161
		};
		await expect(renderSceneToPng(tooBig)).rejects.toMatchObject({ code: 'scene_tidak_valid' });

		const imgId = crypto.randomUUID();
		const imageScene: StudioScene = {
			...createStarterScene('canvas-v1'),
			layers: [
				{
					id: crypto.randomUUID(),
					type: 'image',
					x: 0,
					y: 0,
					width: 200,
					height: 200,
					rotation: 0,
					opacity: 1,
					locked: false,
					visible: true,
					fileId: imgId,
					fit: 'cover',
					cornerRadius: 0
				}
			]
		};

		await expect(
			renderSceneToPng(imageScene, {
				images: new Map([[imgId, { mime: 'image/png', bytes: Buffer.from('not-a-png-header') }]])
			})
		).rejects.toMatchObject({ code: 'gambar_tidak_valid' });

		const oversizedBuf = Buffer.concat([
			onePixelPng,
			Buffer.alloc(STUDIO_LIMITS.maxImageBytes + 1)
		]);
		await expect(
			renderSceneToPng(imageScene, {
				images: new Map([[imgId, { mime: 'image/png', bytes: oversizedBuf }]])
			})
		).rejects.toMatchObject({ code: 'gambar_melebihi_batas' });

		await expect(
			renderSceneToPng(createStarterScene('canvas-v1'), { timeoutMs: -1 })
		).rejects.toMatchObject({
			code: 'konva_timeout'
		});
	});
});

describe('worker/render.ts jalur scene DB dan perlindungan versi basi', () => {
	it('merender scene dari antrean DB, merekam harga produk, dan memblokir persetujuan bila harga berubah', async () => {
		const a = await setupTenant('render-e2e-a');
		const [kopi] = await a.run((db) =>
			db
				.insert(products)
				.values({
					workspaceId: a.workspaceId,
					name: 'Kopi Susu',
					sellPriceIdr: 18500
				})
				.returning()
		);

		const uploadId = await a.run(async (db) => {
			const res = await db.execute<{ id: string }>(
				sql`SELECT store_poster_upload('kopi.png', 'image/png', ${onePixelPng}, 10) AS id`
			);
			return res.rows[0].id;
		});

		const created = await a.submit('studio.create_design', {
			title: 'Promo Kopi Konva',
			width: 800,
			height: 1000,
			backgroundColor: '#F6F1E7'
		});
		const posterId = created.entityId;
		const priceLayerId = crypto.randomUUID();

		await a.submit('studio.apply_ops', {
			posterId,
			expectedVersion: 1,
			ops: [
				{
					op: 'add_layer',
					layer: {
						id: crypto.randomUUID(),
						type: 'image',
						x: 40,
						y: 40,
						width: 720,
						height: 500,
						fileId: uploadId,
						fit: 'cover',
						cornerRadius: 24
					}
				},
				{
					op: 'add_layer',
					layer: {
						id: priceLayerId,
						type: 'text',
						x: 40,
						y: 600,
						width: 720,
						height: 120,
						text: 'Rp 18.500',
						fontFamily: 'Plus Jakarta Sans',
						fontSize: 64,
						fontWeight: 700,
						fill: '#B3261E',
						productId: kopi.id
					}
				}
			]
		});

		await a.submit('studio.render', { posterId, expectedVersion: 2 });

		const outcome = await executeRender({
			pool: database.worker,
			posterId,
			workerId: 'worker-konva-test',
			figcraftBin: 'biner-figcraft-tidak-ada'
		});
		expect(outcome).toBe('selesai');

		const renderedPoster = await a.run((db) => getPoster(db, posterId));
		expect(renderedPoster?.status).toBe('siap');
		expect(renderedPoster?.renderFileId).toBeTruthy();

		const [storedPrices] = await a.run((db) =>
			db
				.select({ renderedPrices: posters.renderedPrices })
				.from(posters)
				.where(eq(posters.id, posterId))
		);
		expect(storedPrices?.renderedPrices).toEqual({ [priceLayerId]: 18500 });

		const file = await a.run((db) => readPosterFile(db, renderedPoster.renderFileId!));
		expect(file?.mime).toBe('image/png');
		expect(pngDimensions(file.bytes)).toEqual({
			magic: '89504e470d0a1a0a',
			width: 800,
			height: 1000
		});

		await database.admin.query('UPDATE products SET sell_price_idr = 21000 WHERE id = $1', [
			kopi.id
		]);
		const staleApprove = await a.submitRaw('poster.approve', {
			posterId,
			version: renderedPoster.version
		});
		expect(staleApprove.kind).toBe('failed');
		if (staleApprove.kind === 'failed') {
			expect(staleApprove.proposal.error).toMatch(/Harga jual berubah/);
		}

		await database.admin.query('UPDATE products SET sell_price_idr = 18500 WHERE id = $1', [
			kopi.id
		]);
		await a.submit('studio.apply_ops', {
			posterId,
			expectedVersion: renderedPoster.version,
			ops: [{ op: 'set_background', color: '#FFFFFF' }]
		});
		const invalidatedPoster = await a.run((db) => getPoster(db, posterId));
		if (!invalidatedPoster) throw new Error('invalidatedPoster tidak ditemukan');
		expect(invalidatedPoster.status).toBe('draf');
		expect(invalidatedPoster.renderFileId).toBeNull();
		const [clearedPrices] = await a.run((db) =>
			db
				.select({ renderedPrices: posters.renderedPrices })
				.from(posters)
				.where(eq(posters.id, posterId))
		);
		expect(clearedPrices?.renderedPrices).toBeNull();

		const editApproveDenied = await a.submitRaw('poster.approve', {
			posterId,
			version: invalidatedPoster.version
		});
		expect(editApproveDenied.kind).toBe('failed');

		await a.submit('studio.render', {
			posterId,
			expectedVersion: invalidatedPoster.version
		});
		const reRenderOutcome = await executeRender({
			pool: database.worker,
			posterId,
			workerId: 'worker-konva-test-2',
			figcraftBin: 'biner-figcraft-tidak-ada'
		});
		expect(reRenderOutcome).toBe('selesai');
		const reRenderedPoster = await a.run((db) => getPoster(db, posterId));
		if (!reRenderedPoster) throw new Error('reRenderedPoster tidak ditemukan');
		expect(reRenderedPoster.status).toBe('siap');

		const validApprove = await a.submitRaw('poster.approve', {
			posterId,
			version: reRenderedPoster.version
		});
		expect(validApprove.kind).toBe('executed');
	});

	it('menolak hasil render versi basi, memaksakan batas scene di worker, dan menjaga isolasi harga antar tenant', async () => {
		const a = await setupTenant('render-stale-a');
		const b = await setupTenant('render-stale-b');

		const [otherProduct] = await b.run((db) =>
			db
				.insert(products)
				.values({
					workspaceId: b.workspaceId,
					name: 'Produk B',
					sellPriceIdr: 50000
				})
				.returning()
		);

		const created = await a.submit('studio.create_design', {
			title: 'Desain Basi',
			width: 640,
			height: 640
		});
		const posterId = created.entityId;
		await a.submit('studio.render', { posterId, expectedVersion: 1 });

		const claim = await database.worker.query<{ version: number }>(
			'SELECT version FROM claim_poster_render($1, $2)',
			[posterId, 'worker-basi']
		);
		expect(claim.rows[0].version).toBe(2);

		const sceneRow = await database.worker.query<{ scene: StudioScene }>(
			'SELECT scene FROM read_poster_scene($1, $2, $3)',
			[posterId, 2, 'worker-basi']
		);
		expect(sceneRow.rows).toHaveLength(1);
		const png = await renderSceneToPng(sceneRow.rows[0].scene);

		await database.admin.query('UPDATE posters SET version = version + 1 WHERE id = $1', [
			posterId
		]);

		const finished = await database.worker.query<{ ok: boolean }>(
			'SELECT finish_poster_render($1, $2, $3, $4, $5) AS ok',
			[posterId, 2, 'worker-basi', png, '{}']
		);
		expect(finished.rows[0].ok).toBe(false);

		const afterStale = await a.run((db) => getPoster(db, posterId));
		expect(afterStale?.renderFileId).toBeNull();
		expect(afterStale?.version).toBe(3);

		const tooManyLayers = Array.from({ length: STUDIO_LIMITS.maxLayers + 1 }, () => ({
			id: crypto.randomUUID(),
			type: 'text',
			x: 0,
			y: 0,
			width: 100,
			height: 40,
			text: 'X',
			fontFamily: 'Inter',
			fontSize: 16,
			fill: '#000000'
		}));
		await database.admin.query(
			"UPDATE posters SET status = 'antre', worker_id = NULL, scene = jsonb_set(scene, '{layers}', $2::jsonb) WHERE id = $1",
			[posterId, JSON.stringify(tooManyLayers)]
		);

		const invalidOutcome = await executeRender({
			pool: database.worker,
			posterId,
			workerId: 'worker-batas',
			figcraftBin: 'biner-figcraft-tidak-ada'
		});
		expect(invalidOutcome).toBe('gagal');
		const failedPoster = await a.run((db) => getPoster(db, posterId));
		expect(failedPoster?.status).toBe('gagal');
		expect(failedPoster?.errorCode).toBe('scene_tidak_valid');

		const crossTenantScene: StudioScene = {
			...createStarterScene('canvas-v1'),
			layers: [
				{
					id: crypto.randomUUID(),
					type: 'text',
					x: 10,
					y: 10,
					width: 300,
					height: 80,
					rotation: 0,
					opacity: 1,
					locked: false,
					visible: true,
					text: 'Harga Rahasia',
					fontFamily: 'Inter',
					fontSize: 32,
					fontWeight: 700,
					fill: '#000000',
					align: 'left',
					lineHeight: 1.2,
					letterSpacing: 0,
					productId: otherProduct.id
				}
			]
		};
		await database.admin.query(
			"UPDATE posters SET status = 'antre', worker_id = NULL, error_code = NULL, scene = $2::jsonb WHERE id = $1",
			[posterId, JSON.stringify(crossTenantScene)]
		);

		const crossOutcome = await executeRender({
			pool: database.worker,
			posterId,
			workerId: 'worker-lintas',
			figcraftBin: 'biner-figcraft-tidak-ada'
		});
		expect(crossOutcome).toBe('gagal');
		const crossFailed = await a.run((db) =>
			db
				.select({ status: posters.status, errorCode: posters.errorCode })
				.from(posters)
				.where(eq(posters.id, posterId))
		);
		expect(crossFailed[0]).toEqual({ status: 'gagal', errorCode: 'harga_kosong' });
	});
});
