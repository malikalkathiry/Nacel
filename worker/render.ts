import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type pg from 'pg';
import { collectSceneFileIds, validateStudioScene } from '../src/lib/studio/scene.ts';
import {
	buildCreateCommand,
	buildFinishCommands,
	findTemplate,
	readCreatedIds,
	type SlotValues
} from '../src/lib/studio/templates.ts';
import {
	KonvaRenderError,
	renderIsolatedSceneToPng,
	type SceneImageAsset
} from './konva-render.ts';

const run = promisify(execFile);

export const renderTimeoutMs = 30_000;

type StepResult = { ok: boolean; result?: unknown };

class RenderFailure extends Error {
	readonly code: string;

	constructor(code: string) {
		super(code);
		this.code = code;
	}
}

async function figcraft(bin: string, dir: string, args: string[]) {
	const roots = ['--automation-read-root', dir, '--automation-write-root', dir];
	try {
		const { stdout } = await run(bin, [...args, ...roots], {
			timeout: renderTimeoutMs,
			maxBuffer: 8 * 1024 * 1024,
			env: { ...process.env, FIGCRAFT_NO_SYSTEM_FONTS: '1' }
		});
		return stdout;
	} catch {
		throw new RenderFailure('figcraft_gagal');
	}
}

function parseSteps(stdout: string) {
	return stdout
		.split('\n')
		.filter((line) => line.startsWith('{'))
		.map((line) => JSON.parse(line) as StepResult);
}

const extensions: Record<string, string> = {
	'image/png': 'png',
	'image/jpeg': 'jpg',
	'image/webp': 'webp'
};

export type RenderInput = {
	pool: pg.Pool;
	posterId: string;
	workerId: string;
	figcraftBin: string;
	timeoutMs?: number;
	konvaChildScript?: string;
	konvaMaxRssMb?: number;
};

export async function executeRender({
	pool,
	posterId,
	workerId,
	figcraftBin,
	timeoutMs = renderTimeoutMs,
	konvaChildScript,
	konvaMaxRssMb
}: RenderInput) {
	const claimed = await pool.query<{
		template_key: string;
		slot_values: SlotValues;
		version: number;
		prices: Record<string, number | null>;
	}>('SELECT * FROM claim_poster_render($1, $2)', [posterId, workerId]);
	const claim = claimed.rows[0];
	if (!claim) return 'skipped';

	let dir: string | null = null;
	try {
		const sceneResult = await pool.query<{
			scene: unknown;
			prices: Record<string, number | null>;
		}>('SELECT * FROM read_poster_scene($1, $2, $3)', [posterId, claim.version, workerId]);
		const sceneRow = sceneResult.rows[0];

		if (sceneRow) {
			const checked = validateStudioScene(sceneRow.scene);
			if (!checked.ok) throw new RenderFailure('scene_tidak_valid');

			const scenePrices: Record<string, number> = {};
			for (const layer of checked.scene.layers) {
				if (layer.type !== 'text' || !layer.productId) continue;
				const price = sceneRow.prices[layer.id];
				if (price == null) throw new RenderFailure('harga_kosong');
				scenePrices[layer.id] = Number(price);
			}

			const images = new Map<string, SceneImageAsset>();
			for (const fileId of collectSceneFileIds(checked.scene)) {
				const file = await pool.query<{ mime: string; bytes: Buffer }>(
					'SELECT * FROM poster_upload_bytes($1, $2)',
					[posterId, fileId]
				);
				if (!file.rows[0]) throw new RenderFailure('foto_hilang');
				images.set(fileId, file.rows[0]);
			}

			const png = await renderIsolatedSceneToPng(checked.scene, {
				images,
				timeoutMs,
				childScript: konvaChildScript,
				maxRssMb: konvaMaxRssMb
			});
			const stored = await pool.query<{ ok: boolean }>(
				'SELECT finish_poster_render($1, $2, $3, $4, $5) AS ok',
				[posterId, claim.version, workerId, png, JSON.stringify(scenePrices)]
			);
			return stored.rows[0].ok ? 'selesai' : 'basi';
		}

		dir = await mkdtemp(join(tmpdir(), 'nacel-poster-'));
		const template = findTemplate(claim.template_key);
		if (!template) throw new RenderFailure('template_hilang');
		const prices: Record<string, number> = {};
		for (const [key, price] of Object.entries(claim.prices)) {
			if (price === null) throw new RenderFailure('harga_kosong');
			prices[key] = Number(price);
		}
		const input = { values: claim.slot_values, prices };

		let photoPath: string | null = null;
		const photo = claim.slot_values.foto;
		if (typeof photo === 'object' && 'fileId' in photo) {
			const file = await pool.query<{ mime: string; bytes: Buffer }>(
				'SELECT * FROM poster_upload_bytes($1, $2)',
				[posterId, photo.fileId]
			);
			if (!file.rows[0]) throw new RenderFailure('foto_hilang');
			photoPath = join(dir, `foto.${extensions[file.rows[0].mime]}`);
			await writeFile(photoPath, file.rows[0].bytes);
		}

		await writeFile(join(dir, 'buat.json'), JSON.stringify([buildCreateCommand(template, input)]));
		const created = parseSteps(
			await figcraft(figcraftBin, dir, [
				'run',
				join(dir, 'buat.json'),
				'--out',
				join(dir, 'dasar.figcraft')
			])
		);
		if (!created[0]?.ok) throw new RenderFailure('resep_gagal');
		const ids = readCreatedIds(template, input, created[0].result);

		await writeFile(
			join(dir, 'selesai.json'),
			JSON.stringify(buildFinishCommands(ids, photoPath, template))
		);
		const finished = parseSteps(
			await figcraft(figcraftBin, dir, [
				'run',
				join(dir, 'selesai.json'),
				'--in',
				join(dir, 'dasar.figcraft'),
				'--out',
				join(dir, 'akhir.figcraft')
			])
		);
		if (finished.some((step) => !step.ok)) throw new RenderFailure('resep_gagal');

		await figcraft(figcraftBin, dir, [
			'render',
			join(dir, 'akhir.figcraft'),
			'-o',
			join(dir, 'poster.png')
		]);
		const png = await readFile(join(dir, 'poster.png'));
		const stored = await pool.query<{ ok: boolean }>(
			'SELECT finish_poster_render($1, $2, $3, $4, $5) AS ok',
			[posterId, claim.version, workerId, png, JSON.stringify(prices)]
		);
		return stored.rows[0].ok ? 'selesai' : 'basi';
	} catch (error) {
		const code =
			error instanceof RenderFailure || error instanceof KonvaRenderError
				? error.code
				: 'tak_terduga';
		await pool.query('SELECT fail_poster_render($1, $2, $3, $4)', [
			posterId,
			claim.version,
			workerId,
			code
		]);
		return 'gagal';
	} finally {
		if (dir) await rm(dir, { recursive: true, force: true });
	}
}
