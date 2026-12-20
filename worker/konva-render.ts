import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { GlobalFonts, loadImage, type Image as NapiImage } from '@napi-rs/canvas';
import Konva from 'konva';
import 'konva/napi-backend';
import { STUDIO_FONT_FILES } from '../src/lib/studio/fonts.ts';
import {
	clipRoundedRect,
	computeImageBox,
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

const defaultFontsDir = resolve(import.meta.dirname, '..', 'static', 'fonts');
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

async function decodeImages(
	scene: StudioScene,
	images: ReadonlyMap<string, SceneImageAsset>,
	deadline: number
): Promise<Map<string, NapiImage>> {
	const meta = new Map<string, { sizeBytes: number; mime: string }>();
	for (const [id, asset] of images.entries()) {
		if (!matchesImageMagic(asset.mime, asset.bytes)) {
			throw new KonvaRenderError('gambar_tidak_valid');
		}
		meta.set(id, { sizeBytes: asset.bytes.length, mime: asset.mime });
	}
	const totalsCheck = validateSceneImageTotals(scene, meta);
	if (!totalsCheck.ok) {
		throw new KonvaRenderError('gambar_melebihi_batas', totalsCheck.error);
	}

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
			if (!img.width || !img.height || img.width <= 0 || img.height <= 0) {
				throw new KonvaRenderError('gambar_rusak');
			}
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
			if (spec.badge) {
				group.add(
					new Konva.Text({
						x: 0,
						y: spec.badge.y,
						width: spec.width,
						height: spec.height,
						text: spec.badge.text,
						fontFamily: 'Plus Jakarta Sans',
						fontSize: spec.badge.fontSize,
						fontStyle: 'bold',
						fill: spec.badge.fill,
						align: 'center'
					})
				);
			}
			return group;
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
			return group;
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
			return group;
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
			return group;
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
			return group;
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
			return group;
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
