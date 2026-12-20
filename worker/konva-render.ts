import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { GlobalFonts, loadImage, type Image as NapiImage } from '@napi-rs/canvas';
import Konva from 'konva';
import 'konva/napi-backend';
import { STUDIO_FONT_FILES } from '../src/lib/studio/fonts.ts';
import {
	clipRoundedRect,
	computeImageBox,
	computeShapeLabel,
	computeShapeSpec,
	computeTextConfig
} from '../src/lib/studio/konva-scene.ts';
import {
	STUDIO_FONT_NAMES,
	STUDIO_LIMITS,
	type StudioLayer,
	type StudioScene,
	validateSceneImageTotals,
	validateStudioScene
} from '../src/lib/studio/scene.ts';

export class KonvaRenderError extends Error {
	readonly code: string;

	constructor(code: string, message?: string) {
		super(message ?? code);
		this.code = code;
	}
}

export type SceneImageAsset = {
	mime: string;
	bytes: Buffer;
};

export type RenderSceneOptions = {
	images?: ReadonlyMap<string, SceneImageAsset>;
	timeoutMs?: number;
	fontsDir?: string;
};

export const STUDIO_IMAGE_RENDER_LIMITS = {
	maxImageWidth: 4096,
	maxImageHeight: 4096,
	maxImagePixels: 16_000_000,
	maxSceneDecodedPixels: 32_000_000
} as const;

export const STUDIO_WORKER_LIMITS = {
	maxOldSpaceMb: 256,
	maxRssMb: 512,
	rssPollMs: 40
} as const;

export type IsolatedRenderOptions = RenderSceneOptions & {
	maxRssMb?: number;
	maxOldSpaceMb?: number;
	childScript?: string;
};

const repoRoot = resolve(import.meta.dirname, '..');
const defaultFontsDir = resolve(repoRoot, 'static', 'fonts');
const defaultChildScript = resolve(import.meta.dirname, 'konva-child.ts');
let registeredDir: string | null = null;

export function registerStudioFonts(fontsDir = defaultFontsDir): readonly string[] {
	if (registeredDir !== fontsDir) {
		for (const spec of STUDIO_FONT_FILES) {
			const filePath = resolve(fontsDir, spec.file);
			if (!existsSync(filePath)) {
				throw new KonvaRenderError('font_hilang', `Berkas font tidak ditemukan: ${spec.file}`);
			}
			const ok = GlobalFonts.registerFromPath(filePath, spec.family);
			if (!ok) {
				throw new KonvaRenderError('font_gagal', `Gagal mendaftarkan font: ${spec.file}`);
			}
		}
		registeredDir = fontsDir;
	}
	const loaded = new Set(GlobalFonts.families.map((entry) => entry.family));
	return STUDIO_FONT_NAMES.filter((name) => loaded.has(name));
}

function matchesImageMagic(mime: string, buf: Buffer): boolean {
	if (buf.length < 12) return false;
	if (mime === 'image/png') {
		return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
	}
	if (mime === 'image/jpeg') {
		return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
	}
	if (mime === 'image/webp') {
		return (
			buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
			buf.subarray(8, 12).toString('ascii') === 'WEBP'
		);
	}
	return false;
}

function assertDeadline(deadline: number) {
	if (Date.now() > deadline) {
		throw new KonvaRenderError('konva_timeout');
	}
}

function parsePngDimensions(buf: Buffer): { width: number; height: number } | null {
	if (buf.length < 24) return null;
	if (
		buf[0] !== 0x89 ||
		buf[1] !== 0x50 ||
		buf[2] !== 0x4e ||
		buf[3] !== 0x47 ||
		buf[4] !== 0x0d ||
		buf[5] !== 0x0a ||
		buf[6] !== 0x1a ||
		buf[7] !== 0x0a ||
		buf.subarray(12, 16).toString('ascii') !== 'IHDR'
	) {
		return null;
	}
	return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function parseJpegDimensions(buf: Buffer): { width: number; height: number } | null {
	if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return null;
	let pos = 2;
	while (pos + 1 < buf.length) {
		while (pos < buf.length && buf[pos] === 0xff) pos += 1;
		if (pos >= buf.length) return null;
		const marker = buf[pos];
		pos += 1;
		if (marker === 0xd9 || marker === 0xda) return null;
		if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
		if (pos + 1 >= buf.length) return null;
		const segLen = buf.readUInt16BE(pos);
		if (segLen < 2 || pos + segLen > buf.length) return null;
		const isSof =
			(marker >= 0xc0 && marker <= 0xc3) ||
			(marker >= 0xc5 && marker <= 0xc7) ||
			(marker >= 0xc9 && marker <= 0xcb) ||
			(marker >= 0xcd && marker <= 0xcf);
		if (isSof) {
			if (segLen < 7 || pos + 7 > buf.length) return null;
			return { height: buf.readUInt16BE(pos + 3), width: buf.readUInt16BE(pos + 5) };
		}
		pos += segLen;
	}
	return null;
}

function parseWebpDimensions(buf: Buffer): { width: number; height: number } | null {
	if (
		buf.length < 30 ||
		buf.subarray(0, 4).toString('ascii') !== 'RIFF' ||
		buf.subarray(8, 12).toString('ascii') !== 'WEBP'
	) {
		return null;
	}
	const chunk = buf.subarray(12, 16).toString('ascii');
	if (chunk === 'VP8 ') {
		if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) return null;
		return {
			width: buf.readUInt16LE(26) & 0x3fff,
			height: buf.readUInt16LE(28) & 0x3fff
		};
	}
	if (chunk === 'VP8L') {
		if (buf.length < 25 || buf[20] !== 0x2f) return null;
		const bits = buf.readUInt32LE(21);
		return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
	}
	if (chunk === 'VP8X') {
		return {
			width: 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16)),
			height: 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
		};
	}
	return null;
}

export function inspectRasterDimensions(
	mime: string,
	buf: Buffer
): { width: number; height: number } | null {
	if (mime === 'image/png') return parsePngDimensions(buf);
	if (mime === 'image/jpeg') return parseJpegDimensions(buf);
	if (mime === 'image/webp') return parseWebpDimensions(buf);
	return null;
}

function assertDimensionsWithinLimit(dims: { width: number; height: number }) {
	if (dims.width <= 0 || dims.height <= 0) {
		throw new KonvaRenderError('gambar_rusak');
	}
	if (
		dims.width > STUDIO_IMAGE_RENDER_LIMITS.maxImageWidth ||
		dims.height > STUDIO_IMAGE_RENDER_LIMITS.maxImageHeight ||
		dims.width * dims.height > STUDIO_IMAGE_RENDER_LIMITS.maxImagePixels
	) {
		throw new KonvaRenderError(
			'gambar_terlalu_besar',
			`Dimensi gambar ${dims.width}x${dims.height} melebihi batas render`
		);
	}
}

export function preflightSceneImages(
	scene: StudioScene,
	images: ReadonlyMap<string, SceneImageAsset>
): Map<string, { width: number; height: number }> {
	const meta = new Map<string, { sizeBytes: number; mime: string }>();
	const dimsById = new Map<string, { width: number; height: number }>();
	for (const [id, asset] of images.entries()) {
		if (!matchesImageMagic(asset.mime, asset.bytes)) {
			throw new KonvaRenderError('gambar_tidak_valid');
		}
		const dims = inspectRasterDimensions(asset.mime, asset.bytes);
		if (!dims) throw new KonvaRenderError('gambar_rusak');
		assertDimensionsWithinLimit(dims);
		meta.set(id, { sizeBytes: asset.bytes.length, mime: asset.mime });
		dimsById.set(id, dims);
	}
	const totalsCheck = validateSceneImageTotals(scene, meta);
	if (!totalsCheck.ok) {
		throw new KonvaRenderError('gambar_melebihi_batas', totalsCheck.error);
	}
	const seen = new Set<string>();
	let scenePixels = 0;
	for (const layer of scene.layers) {
		if (layer.type !== 'image' || seen.has(layer.fileId)) continue;
		seen.add(layer.fileId);
		const dims = dimsById.get(layer.fileId);
		if (!dims) throw new KonvaRenderError('foto_hilang');
		scenePixels += dims.width * dims.height;
		if (scenePixels > STUDIO_IMAGE_RENDER_LIMITS.maxSceneDecodedPixels) {
			throw new KonvaRenderError(
				'gambar_terlalu_besar',
				`Total piksel gambar scene (${scenePixels}) melebihi batas`
			);
		}
	}
	return dimsById;
}

async function decodeImages(
	scene: StudioScene,
	images: ReadonlyMap<string, SceneImageAsset>,
	deadline: number
): Promise<Map<string, NapiImage>> {
	preflightSceneImages(scene, images);

	const decoded = new Map<string, NapiImage>();
	for (const layer of scene.layers) {
		if (layer.type !== 'image' || decoded.has(layer.fileId)) continue;
		assertDeadline(deadline);
		const asset = images.get(layer.fileId);
		if (!asset) {
			throw new KonvaRenderError('foto_hilang');
		}
		const remaining = Math.max(1, deadline - Date.now());
		let timer: ReturnType<typeof setTimeout> | undefined;
		try {
			const img = await Promise.race([
				loadImage(asset.bytes),
				new Promise<never>((_, reject) => {
					timer = setTimeout(() => reject(new KonvaRenderError('konva_timeout')), remaining);
				})
			]);
			assertDimensionsWithinLimit({ width: img.width, height: img.height });
			decoded.set(layer.fileId, img);
		} catch (error) {
			if (error instanceof KonvaRenderError) throw error;
			throw new KonvaRenderError('gambar_rusak');
		} finally {
			if (timer) clearTimeout(timer);
		}
	}
	return decoded;
}

function addShapeLabelNode(group: Konva.Group, layer: Extract<StudioLayer, { type: 'shape' }>) {
	const labelSpec = computeShapeLabel(layer);
	if (labelSpec) {
		group.add(new Konva.Text(labelSpec));
	}
	return group;
}

function buildShapeNode(layer: Extract<StudioLayer, { type: 'shape' }>): Konva.Group {
	const group = new Konva.Group({
		x: layer.x,
		y: layer.y,
		width: layer.width,
		height: layer.height,
		rotation: layer.rotation,
		opacity: layer.opacity
	});
	const spec = computeShapeSpec(layer);

	switch (spec.kind) {
		case 'rect': {
			group.add(
				new Konva.Rect({
					x: 0,
					y: 0,
					width: spec.width,
					height: spec.height,
					fill: spec.fill,
					stroke: spec.stroke,
					strokeWidth: spec.strokeWidth,
					cornerRadius: spec.cornerRadius
				})
			);
			return addShapeLabelNode(group, layer);
		}
		case 'ellipse': {
			group.add(
				new Konva.Ellipse({
					x: spec.x,
					y: spec.y,
					radiusX: spec.radiusX,
					radiusY: spec.radiusY,
					fill: spec.fill,
					stroke: spec.stroke,
					strokeWidth: spec.strokeWidth
				})
			);
			return addShapeLabelNode(group, layer);
		}
		case 'line': {
			group.add(
				new Konva.Line({
					points: spec.points,
					stroke: spec.stroke,
					strokeWidth: spec.strokeWidth,
					lineCap: 'round'
				})
			);
			return addShapeLabelNode(group, layer);
		}
		case 'polygon': {
			group.add(
				new Konva.RegularPolygon({
					x: spec.x,
					y: spec.y,
					sides: spec.sides,
					radius: spec.radius,
					fill: spec.fill,
					stroke: spec.stroke,
					strokeWidth: spec.strokeWidth
				})
			);
			return addShapeLabelNode(group, layer);
		}
		case 'star': {
			group.add(
				new Konva.Star({
					x: spec.x,
					y: spec.y,
					numPoints: 5,
					innerRadius: spec.innerRadius,
					outerRadius: spec.outerRadius,
					fill: spec.fill,
					stroke: spec.stroke,
					strokeWidth: spec.strokeWidth
				})
			);
			return addShapeLabelNode(group, layer);
		}
		case 'path': {
			group.add(
				new Konva.Path({
					x: 0,
					y: 0,
					data: spec.data,
					scaleX: spec.scaleX,
					scaleY: spec.scaleY,
					fill: spec.fill,
					stroke: spec.stroke,
					strokeWidth: spec.strokeWidth
				})
			);
			return addShapeLabelNode(group, layer);
		}
	}
}

function buildImageNode(
	layer: Extract<StudioLayer, { type: 'image' }>,
	img: NapiImage
): Konva.Group {
	const box = computeImageBox(layer, img.width, img.height);
	const group = new Konva.Group({
		x: layer.x,
		y: layer.y,
		width: layer.width,
		height: layer.height,
		rotation: layer.rotation,
		opacity: layer.opacity,
		clipFunc: (ctx) => clipRoundedRect(ctx, layer.width, layer.height, box.cornerRadius)
	});
	group.add(
		new Konva.Image({
			image: img as unknown as CanvasImageSource,
			x: box.offsetX,
			y: box.offsetY,
			width: box.drawWidth,
			height: box.drawHeight
		})
	);
	return group;
}

export async function renderSceneToPng(
	rawScene: unknown,
	options: RenderSceneOptions = {}
): Promise<Buffer> {
	const timeoutMs = options.timeoutMs ?? 30_000;
	const deadline = Date.now() + timeoutMs;
	assertDeadline(deadline);

	const checked = validateStudioScene(rawScene);
	if (!checked.ok) {
		throw new KonvaRenderError('scene_tidak_valid', checked.error);
	}
	const scene = checked.scene;
	if (scene.width * scene.height > STUDIO_LIMITS.maxTotalPixels) {
		throw new KonvaRenderError('scene_tidak_valid');
	}

	registerStudioFonts(options.fontsDir);
	const decoded = await decodeImages(scene, options.images ?? new Map(), deadline);
	assertDeadline(deadline);

	const stage = new Konva.Stage({
		container: undefined,
		width: scene.width,
		height: scene.height
	});
	try {
		const konvaLayer = new Konva.Layer();
		konvaLayer.add(
			new Konva.Rect({
				x: 0,
				y: 0,
				width: scene.width,
				height: scene.height,
				fill: scene.background.color
			})
		);

		for (const layer of scene.layers) {
			assertDeadline(deadline);
			if (!layer.visible) continue;
			if (layer.type === 'shape') {
				konvaLayer.add(buildShapeNode(layer));
			} else if (layer.type === 'image') {
				const img = decoded.get(layer.fileId);
				if (!img) throw new KonvaRenderError('foto_hilang');
				konvaLayer.add(buildImageNode(layer, img));
			} else if (layer.type === 'text') {
				konvaLayer.add(new Konva.Text(computeTextConfig(layer)));
			}
		}

		stage.add(konvaLayer);
		assertDeadline(deadline);
		const canvas = stage.toCanvas({ pixelRatio: 1 }) as unknown as {
			toBuffer: (mime: 'image/png') => Buffer;
		};
		assertDeadline(deadline);
		return canvas.toBuffer('image/png');
	} finally {
		stage.destroy();
	}
}

async function readProcessRssBytes(pid: number): Promise<number | null> {
	try {
		const statm = await readFile(`/proc/${pid}/statm`, 'utf8');
		const pages = Number(statm.trim().split(/\s+/)[1]);
		return Number.isFinite(pages) && pages > 0 ? pages * 4096 : null;
	} catch {
		return null;
	}
}

type ChildReply = { ok: true; pngBase64: string } | { ok: false; code?: string; message?: string };

export function buildIsolatedChildEnv(maxRssMb: number): NodeJS.ProcessEnv {
	return {
		NODE_ENV: process.env.NODE_ENV ?? 'production',
		PATH: process.env.PATH ?? '/usr/local/bin:/usr/bin:/bin',
		LANG: process.env.LANG ?? 'C.UTF-8',
		TZ: process.env.TZ ?? 'Asia/Jakarta',
		HOME: tmpdir(),
		NACEL_KONVA_MAX_RSS_MB: String(maxRssMb)
	};
}

export function buildIsolatedChildArgs(options: {
	childScript: string;
	maxOldSpaceMb: number;
	fontsDir?: string;
}): string[] {
	const readRoots = [
		resolve(repoRoot, 'worker'),
		resolve(repoRoot, 'src', 'lib', 'studio'),
		resolve(repoRoot, 'node_modules'),
		resolve(options.fontsDir ?? defaultFontsDir),
		resolve(options.childScript)
	];
	return [
		'--permission',
		'--allow-addons',
		...new Set(readRoots).values().map((root) => `--allow-fs-read=${root}`),
		`--max-old-space-size=${options.maxOldSpaceMb}`,
		options.childScript
	];
}

export async function renderIsolatedSceneToPng(
	rawScene: unknown,
	options: IsolatedRenderOptions = {}
): Promise<Buffer> {
	const checked = validateStudioScene(rawScene);
	if (!checked.ok) {
		throw new KonvaRenderError('scene_tidak_valid', checked.error);
	}
	if (checked.scene.width * checked.scene.height > STUDIO_LIMITS.maxTotalPixels) {
		throw new KonvaRenderError('scene_tidak_valid');
	}
	const images = options.images ?? new Map<string, SceneImageAsset>();
	preflightSceneImages(checked.scene, images);

	const timeoutMs = options.timeoutMs ?? 30_000;
	const maxRssMb = options.maxRssMb ?? STUDIO_WORKER_LIMITS.maxRssMb;
	const maxOldSpaceMb = options.maxOldSpaceMb ?? STUDIO_WORKER_LIMITS.maxOldSpaceMb;
	const childScript = options.childScript ?? defaultChildScript;
	const maxRssBytes = maxRssMb * 1024 * 1024;
	const childArgs = buildIsolatedChildArgs({
		childScript,
		maxOldSpaceMb,
		fontsDir: options.fontsDir
	});

	return await new Promise<Buffer>((resolvePng, rejectPng) => {
		const child = spawn(process.execPath, childArgs, {
			stdio: ['pipe', 'ignore', 'pipe', 'ipc'],
			env: buildIsolatedChildEnv(maxRssMb)
		});
		let settled = false;
		let stderrBuf = '';

		const cleanup = () => {
			clearTimeout(timeoutTimer);
			clearInterval(rssInterval);
		};

		const fail = (err: KonvaRenderError) => {
			if (settled) return;
			settled = true;
			cleanup();
			if (child.exitCode === null && !child.killed) {
				child.kill('SIGKILL');
			}
			rejectPng(err);
		};

		const timeoutTimer = setTimeout(() => {
			fail(new KonvaRenderError('konva_timeout'));
		}, timeoutMs);

		const rssInterval = setInterval(() => {
			if (!child.pid || settled) return;
			void readProcessRssBytes(child.pid).then((rss) => {
				if (rss !== null && rss > maxRssBytes) {
					fail(
						new KonvaRenderError(
							'konva_memori',
							`Memori render anak (${Math.round(rss / 1048576)} MB) melebihi batas ${maxRssMb} MB`
						)
					);
				}
			});
		}, STUDIO_WORKER_LIMITS.rssPollMs);

		child.stderr?.on('data', (chunk: Buffer) => {
			if (stderrBuf.length < 2048) stderrBuf += chunk.toString('utf8');
		});

		child.on('message', (msg: ChildReply) => {
			if (settled) return;
			settled = true;
			cleanup();
			if (msg && msg.ok && typeof msg.pngBase64 === 'string') {
				resolvePng(Buffer.from(msg.pngBase64, 'base64'));
				return;
			}
			const errMsg = msg && !msg.ok ? msg.message : stderrBuf || undefined;
			const code = msg && !msg.ok && msg.code ? msg.code : 'konva_gagal';
			rejectPng(new KonvaRenderError(code, errMsg));
		});

		child.on('error', (err) => {
			fail(new KonvaRenderError('konva_gagal', err.message));
		});

		child.on('exit', (code, signal) => {
			if (settled) return;
			if (signal === 'SIGKILL') {
				fail(new KonvaRenderError('konva_memori'));
				return;
			}
			fail(new KonvaRenderError('konva_gagal', stderrBuf || `exit=${code ?? 'unknown'}`));
		});

		const requestJson = JSON.stringify({
			scene: checked.scene,
			images: [...images.entries()].map(([id, asset]) => [
				id,
				{ mime: asset.mime, bytesBase64: asset.bytes.toString('base64') }
			]),
			timeoutMs,
			fontsDir: options.fontsDir
		});
		child.stdin?.end(requestJson);
	});
}
