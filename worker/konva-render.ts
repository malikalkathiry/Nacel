import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { GlobalFonts, loadImage, type Image as NapiImage } from '@napi-rs/canvas';
import Konva from 'konva';
import 'konva/napi-backend';
import { STUDIO_FONT_FILES, resolveStudioFontStyle } from '../src/lib/studio/fonts.ts';
import {
	STUDIO_FONT_NAMES,
	STUDIO_LIMITS,
	type StudioLayer,
	type StudioScene,
	validateSceneImageTotals,
	validateStudioScene
} from '../src/lib/studio/scene.ts';
import { ARROW_RIGHT_PATH, badgeLabelForShape, badgeTextColor } from '../src/lib/studio/shapes.ts';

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
	const stroke = layer.stroke ?? undefined;
	const strokeWidth = layer.stroke ? layer.strokeWidth : 0;

	switch (layer.shape) {
		case 'rect': {
			group.add(
				new Konva.Rect({
					x: 0,
					y: 0,
					width: layer.width,
					height: layer.height,
					fill: layer.fill,
					stroke,
					strokeWidth,
					cornerRadius: layer.cornerRadius
				})
			);
			return group;
		}
		case 'ellipse': {
			group.add(
				new Konva.Ellipse({
					x: layer.width / 2,
					y: layer.height / 2,
					radiusX: layer.width / 2,
					radiusY: layer.height / 2,
					fill: layer.fill,
					stroke,
					strokeWidth
				})
			);
			return group;
		}
		case 'line': {
			group.add(
				new Konva.Line({
					points: [0, layer.height / 2, layer.width, layer.height / 2],
					stroke: layer.stroke ?? layer.fill,
					strokeWidth: strokeWidth > 0 ? strokeWidth : Math.max(2, Math.min(layer.height, 12)),
					lineCap: 'round'
				})
			);
			return group;
		}
		case 'polygon': {
			group.add(
				new Konva.RegularPolygon({
					x: layer.width / 2,
					y: layer.height / 2,
					sides: layer.sides ?? 6,
					radius: Math.min(layer.width, layer.height) / 2,
					fill: layer.fill,
					stroke,
					strokeWidth
				})
			);
			return group;
		}
		case 'star': {
			const outer = Math.min(layer.width, layer.height) / 2;
			group.add(
				new Konva.Star({
					x: layer.width / 2,
					y: layer.height / 2,
					numPoints: 5,
					innerRadius: outer * 0.44,
					outerRadius: outer,
					fill: layer.fill,
					stroke,
					strokeWidth
				})
			);
			return group;
		}
		case 'arrow_right': {
			group.add(
				new Konva.Path({
					x: 0,
					y: 0,
					data: ARROW_RIGHT_PATH,
					scaleX: layer.width / 100,
					scaleY: layer.height / 100,
					fill: layer.fill,
					stroke,
					strokeWidth
				})
			);
			return group;
		}
		case 'price_box':
		case 'badge_promo':
		case 'badge_diskon':
		case 'badge_baru':
		case 'badge_halal': {
			const pillRadius =
				layer.cornerRadius > 0
					? Math.min(layer.cornerRadius, Math.min(layer.width, layer.height) / 2)
					: Math.round(Math.min(layer.width, layer.height) * 0.25);
			group.add(
				new Konva.Rect({
					x: 0,
					y: 0,
					width: layer.width,
					height: layer.height,
					fill: layer.fill,
					stroke,
					strokeWidth,
					cornerRadius: pillRadius
				})
			);
			const label = badgeLabelForShape(layer.shape);
			if (label) {
				const fontSize = Math.max(10, Math.round(layer.height * 0.44));
				group.add(
					new Konva.Text({
						x: 0,
						y: Math.max(0, Math.round((layer.height - fontSize) / 2)),
						width: layer.width,
						height: layer.height,
						text: label,
						fontFamily: 'Plus Jakarta Sans',
						fontSize,
						fontStyle: 'bold',
						fill: badgeTextColor(layer.fill),
						align: 'center'
					})
				);
			}
			return group;
		}
	}
}

function buildImageNode(
	layer: Extract<StudioLayer, { type: 'image' }>,
	img: NapiImage
): Konva.Group {
	const r = Math.min(layer.cornerRadius, layer.width / 2, layer.height / 2);
	const scale =
		layer.fit === 'contain'
			? Math.min(layer.width / img.width, layer.height / img.height)
			: Math.max(layer.width / img.width, layer.height / img.height);
	const drawWidth = img.width * scale;
	const drawHeight = img.height * scale;
	const offsetX = (layer.width - drawWidth) / 2;
	const offsetY = (layer.height - drawHeight) / 2;

	const group = new Konva.Group({
		x: layer.x,
		y: layer.y,
		width: layer.width,
		height: layer.height,
		rotation: layer.rotation,
		opacity: layer.opacity,
		clipFunc: (ctx) => {
			if (r <= 0) {
				ctx.rect(0, 0, layer.width, layer.height);
				return;
			}
			ctx.beginPath();
			ctx.moveTo(r, 0);
			ctx.lineTo(layer.width - r, 0);
			ctx.quadraticCurveTo(layer.width, 0, layer.width, r);
			ctx.lineTo(layer.width, layer.height - r);
			ctx.quadraticCurveTo(layer.width, layer.height, layer.width - r, layer.height);
			ctx.lineTo(r, layer.height);
			ctx.quadraticCurveTo(0, layer.height, 0, layer.height - r);
			ctx.lineTo(0, r);
			ctx.quadraticCurveTo(0, 0, r, 0);
			ctx.closePath();
		}
	});
	group.add(
		new Konva.Image({
			image: img as unknown as CanvasImageSource,
			x: offsetX,
			y: offsetY,
			width: drawWidth,
			height: drawHeight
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
				konvaLayer.add(
					new Konva.Text({
						x: layer.x,
						y: layer.y,
						width: layer.width,
						height: layer.height,
						rotation: layer.rotation,
						opacity: layer.opacity,
						text: layer.text,
						fontFamily: layer.fontFamily,
						fontSize: layer.fontSize,
						fontStyle: resolveStudioFontStyle(layer.fontFamily, layer.fontWeight),
						fill: layer.fill,
						align: layer.align,
						lineHeight: layer.lineHeight,
						letterSpacing: layer.letterSpacing,
						wrap: 'word'
					})
				);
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
