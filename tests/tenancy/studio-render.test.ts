import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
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
	buildIsolatedChildEnv,
	inspectRasterDimensions,
	KonvaRenderError,
	preflightSceneImages,
	registerStudioFonts,
	renderIsolatedSceneToPng,
	renderSceneToPng,
	STUDIO_IMAGE_RENDER_LIMITS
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

	it('menolak bom dimensi raster saat preflight sebelum decode gambar', async () => {
		const fakeBigPng = Buffer.from(onePixelPng);
		fakeBigPng.writeUInt32BE(5000, 16);
		fakeBigPng.writeUInt32BE(4000, 20);
		expect(inspectRasterDimensions('image/png', fakeBigPng)).toEqual({
			width: 5000,
			height: 4000
		});

		const fakeBigJpeg = Buffer.from([
			0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x13, 0x88, 0x13, 0x88, 0x01, 0x01, 0x11, 0x00,
			0xff, 0xd9
		]);
		expect(inspectRasterDimensions('image/jpeg', fakeBigJpeg)).toEqual({
			width: 5000,
			height: 5000
		});
		expect(() =>
			preflightSceneImages(
				createStarterScene('canvas-v1'),
				new Map([['bad-jpg', { mime: 'image/jpeg', bytes: fakeBigJpeg }]])
			)
		).toThrowError(expect.objectContaining({ code: 'gambar_terlalu_besar' }));

		const fakeBigWebp = Buffer.alloc(30);
		fakeBigWebp.write('RIFF', 0, 'ascii');
		fakeBigWebp.write('WEBP', 8, 'ascii');
		fakeBigWebp.write('VP8X', 12, 'ascii');
		fakeBigWebp[24] = 0x10;
		fakeBigWebp[25] = 0x13;
		fakeBigWebp[27] = 0x10;
		fakeBigWebp[28] = 0x13;
		expect(inspectRasterDimensions('image/webp', fakeBigWebp)).toEqual({
			width: 4881,
			height: 4881
		});

		const imgId = crypto.randomUUID();
		const sceneWithBigImg: StudioScene = {
			...createStarterScene('canvas-v1'),
			layers: [
				{
					id: crypto.randomUUID(),
					type: 'image',
					x: 0,
					y: 0,
					width: 400,
					height: 400,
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

		expect(() =>
			preflightSceneImages(
				sceneWithBigImg,
				new Map([[imgId, { mime: 'image/png', bytes: fakeBigPng }]])
			)
		).toThrowError(expect.objectContaining({ code: 'gambar_terlalu_besar' }));

		await expect(
			renderIsolatedSceneToPng(sceneWithBigImg, {
				images: new Map([[imgId, { mime: 'image/png', bytes: fakeBigPng }]])
			})
		).rejects.toMatchObject({ code: 'gambar_terlalu_besar' });

		const img1 = crypto.randomUUID();
		const img2 = crypto.randomUUID();
		const img3 = crypto.randomUUID();
		const fourK = Buffer.from(onePixelPng);
		fourK.writeUInt32BE(4000, 16);
		fourK.writeUInt32BE(3500, 20);
		expect(4000 * 3500).toBeLessThanOrEqual(STUDIO_IMAGE_RENDER_LIMITS.maxImagePixels);
		const budgetOverflowScene: StudioScene = {
			...createStarterScene('canvas-v1'),
			layers: [img1, img2, img3].map((fileId) => ({
				id: crypto.randomUUID(),
				type: 'image' as const,
				x: 0,
				y: 0,
				width: 200,
				height: 200,
				rotation: 0,
				opacity: 1,
				locked: false,
				visible: true,
				fileId,
				fit: 'cover' as const,
				cornerRadius: 0
			}))
		};
		expect(() =>
			preflightSceneImages(
				budgetOverflowScene,
				new Map([
					[img1, { mime: 'image/png', bytes: fourK }],
					[img2, { mime: 'image/png', bytes: fourK }],
					[img3, { mime: 'image/png', bytes: fourK }]
				])
			)
		).toThrowError(expect.objectContaining({ code: 'gambar_terlalu_besar' }));
	});

	it('mengisolasi render di proses anak: SIGKILL timeout <= timeout+2 dtk dan batas RSS menjaga worker induk tetap hidup', async () => {
		const a = await setupTenant('render-isolate');
		const created = await a.submit('studio.create_design', {
			title: 'Poster Isolasi',
			templateKey: 'canvas-v1',
			width: 1080,
			height: 1080
		});
		const posterId = created.entityId;
		const tmpDir = await mkdtemp(join(tmpdir(), 'nacel-konva-child-'));
		try {
			const hangScript = join(tmpDir, 'hang-child.mjs');
			await writeFile(hangScript, 'process.stdin.resume(); setInterval(() => {}, 1000);\n', 'utf8');
			const oomScript = join(tmpDir, 'oom-child.mjs');
			await writeFile(
				oomScript,
				'process.stdin.resume(); const bufs = []; setInterval(() => { const b = Buffer.alloc(16 * 1024 * 1024, 1); bufs.push(b); }, 25);\n',
				'utf8'
			);

			await a.submit('studio.render', { posterId, expectedVersion: 1 });
			const startTimeout = Date.now();
			const timeoutOutcome = await executeRender({
				pool: database.worker,
				posterId,
				workerId: 'worker-timeout-child',
				figcraftBin: 'biner-figcraft-tidak-ada',
				timeoutMs: 250,
				konvaChildScript: hangScript
			});
			const elapsedTimeout = Date.now() - startTimeout;
			expect(timeoutOutcome).toBe('gagal');
			expect(elapsedTimeout).toBeLessThanOrEqual(2250);
			const afterTimeout = await a.run((db) => getPoster(db, posterId));
			expect(afterTimeout?.status).toBe('gagal');
			expect(afterTimeout?.errorCode).toBe('konva_timeout');

			await database.admin.query(
				"UPDATE posters SET status = 'antre', worker_id = NULL, error_code = NULL WHERE id = $1",
				[posterId]
			);
			const oomOutcome = await executeRender({
				pool: database.worker,
				posterId,
				workerId: 'worker-oom-child',
				figcraftBin: 'biner-figcraft-tidak-ada',
				timeoutMs: 5000,
				konvaMaxRssMb: 64,
				konvaChildScript: oomScript
			});
			expect(oomOutcome).toBe('gagal');
			const afterOom = await a.run((db) => getPoster(db, posterId));
			expect(afterOom?.status).toBe('gagal');
			expect(afterOom?.errorCode).toBe('konva_memori');
		} finally {
			await rm(tmpDir, { recursive: true, force: true });
		}
	});

	it('menjalankan proses anak dengan env minimal tanpa rahasia dan izin baca terbatas', async () => {
		const prevDb = process.env.DATABASE_URL;
		const prevHermes = process.env.HERMES_API_KEY;
		const prevTool = process.env.AGENT_TOOL_KEY;
		const prevSecrets = process.env.SECRETS_KEY;
		process.env.DATABASE_URL = 'postgres://rahasia:rahasia@localhost/prod';
		process.env.HERMES_API_KEY = 'hermes-secret-test';
		process.env.AGENT_TOOL_KEY = 'tool-secret-test';
		process.env.SECRETS_KEY = 'secrets-key-test';

		const env = buildIsolatedChildEnv(512);
		expect(env.DATABASE_URL).toBeUndefined();
		expect(env.HERMES_API_KEY).toBeUndefined();
		expect(env.AGENT_TOOL_KEY).toBeUndefined();
		expect(env.SECRETS_KEY).toBeUndefined();
		expect(env.NACEL_KONVA_MAX_RSS_MB).toBe('512');

		const tmpDir = await mkdtemp(join(tmpdir(), 'nacel-konva-env-'));
		try {
			const probeScript = join(tmpDir, 'probe-child.mjs');
			await writeFile(
				probeScript,
				`import { readFileSync } from 'node:fs';
let fsBlocked = false;
try {
  readFileSync('/etc/hosts', 'utf8');
} catch (err) {
  fsBlocked = err?.code === 'ERR_ACCESS_DENIED';
}
const hasLeak = Boolean(process.env.DATABASE_URL || process.env.HERMES_API_KEY || process.env.AGENT_TOOL_KEY || process.env.SECRETS_KEY);
if (!fsBlocked || hasLeak) {
  process.send({ ok: false, code: hasLeak ? 'env_leak' : 'fs_not_blocked', message: String({ fsBlocked, hasLeak }) }, () => process.exit(1));
} else {
  const minPng = Buffer.from('${onePixelPng.toString('base64')}', 'base64');
  process.send({ ok: true, pngBase64: minPng.toString('base64') }, () => process.exit(0));
}
`,
				'utf8'
			);
			const res = await renderIsolatedSceneToPng(createStarterScene('canvas-v1'), {
				childScript: probeScript,
				timeoutMs: 5000
			});
			expect(res.equals(onePixelPng)).toBe(true);
		} finally {
			if (prevDb === undefined) delete process.env.DATABASE_URL;
			else process.env.DATABASE_URL = prevDb;
			if (prevHermes === undefined) delete process.env.HERMES_API_KEY;
			else process.env.HERMES_API_KEY = prevHermes;
			if (prevTool === undefined) delete process.env.AGENT_TOOL_KEY;
			else process.env.AGENT_TOOL_KEY = prevTool;
			if (prevSecrets === undefined) delete process.env.SECRETS_KEY;
			else process.env.SECRETS_KEY = prevSecrets;
			await rm(tmpDir, { recursive: true, force: true });
		}
	});

	it('merender label teks di dalam bentuk rect dan ellipse di worker Konva Node', async () => {
		const sceneWithLabels: StudioScene = {
			schemaVersion: 1,
			width: 512,
			height: 512,
			background: { color: '#FFFFFF' },
			layers: [
				{
					id: crypto.randomUUID(),
					type: 'shape',
					shape: 'rect',
					x: 40,
					y: 40,
					width: 432,
					height: 180,
					rotation: 0,
					opacity: 1,
					locked: false,
					visible: true,
					fill: '#1D4ED8',
					stroke: null,
					strokeWidth: 0,
					cornerRadius: 16,
					label: 'PROMO SPESIAL',
					labelFontFamily: 'Plus Jakarta Sans',
					labelFontSize: 42,
					labelColor: '#FFFFFF'
				},
				{
					id: crypto.randomUUID(),
					type: 'shape',
					shape: 'ellipse',
					x: 40,
					y: 260,
					width: 432,
					height: 180,
					rotation: 0,
					opacity: 1,
					locked: false,
					visible: true,
					fill: '#FACC15',
					stroke: null,
					strokeWidth: 0,
					cornerRadius: 0,
					label: 'BARU HARI INI',
					labelFontFamily: 'Montserrat',
					labelFontSize: 38,
					labelColor: '#111827'
				}
			]
		};
		const png = await renderSceneToPng(sceneWithLabels);
		const img = await loadImage(png);
		const canvas = createCanvas(img.width, img.height);
		const ctx = canvas.getContext('2d');
		ctx.drawImage(img, 0, 0);
		const data = ctx.getImageData(0, 0, img.width, img.height).data;

		let whiteLabelPixels = 0;
		for (let y = 70; y < 190; y += 1) {
			for (let x = 70; x < 440; x += 1) {
				const off = (y * img.width + x) * 4;
				if (data[off] > 230 && data[off + 1] > 230 && data[off + 2] > 230) {
					whiteLabelPixels += 1;
				}
			}
		}
		expect(whiteLabelPixels).toBeGreaterThan(80);

		let darkLabelPixels = 0;
		for (let y = 290; y < 410; y += 1) {
			for (let x = 70; x < 440; x += 1) {
				const off = (y * img.width + x) * 4;
				if (data[off] < 60 && data[off + 1] < 60 && data[off + 2] < 60) {
					darkLabelPixels += 1;
				}
			}
		}
		expect(darkLabelPixels).toBeGreaterThan(80);
	});
});
