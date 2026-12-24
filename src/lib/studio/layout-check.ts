import { sanitizePromptLabel } from './agent-prompt.ts';
import { computeShapeLabel } from './konva-scene.ts';
import {
	layerPlainText,
	type StudioFontName,
	type StudioLayer,
	type StudioScene,
	type StudioShapeType
} from './scene.ts';

export type LayoutWarningCode =
	'menimpa' | 'bertabrakan' | 'terpotong' | 'keluar_kanvas' | 'lainnya';

export type LayoutWarning = {
	code: LayoutWarningCode;
	layerId: string;
	targetId?: string;
	message: string;
};

const GLYPH_EM: Record<StudioFontName, readonly [regular: number, bold: number, upper: number]> = {
	Inter: [0.51, 0.52, 1.2],
	'Plus Jakarta Sans': [0.5, 0.51, 1.2],
	Montserrat: [0.54, 0.56, 1.2],
	Poppins: [0.52, 0.54, 1.2],
	'Bebas Neue': [0.35, 0.35, 1],
	'Playfair Display': [0.485, 0.5, 1.2],
	Lora: [0.5, 0.515, 1.2],
	Caveat: [0.375, 0.38, 1.2],
	Pacifico: [0.49, 0.49, 1.6],
	'JetBrains Mono': [0.6, 0.6, 1]
};

const INK_HEIGHT_RATIO = 0.75;
const MIN_VISIBLE_ALPHA = 0.35;
const FILL_COVERAGE_LIMIT = 0.12;
const IMAGE_COVERAGE_LIMIT = 0.35;
const TEXT_COVERAGE_LIMIT = 0.08;
const EDGE_HIT_LIMIT = 3;
const MIN_EDGE_DETECT_WIDTH = 6;
const CANVAS_TOLERANCE = 2;
const WRAP_SLACK = 1.08;
const MAX_SAMPLES = 600;
const MIN_SAMPLE_STEP = 3;

type Rect = { x: number; y: number; width: number; height: number };
type Point = readonly [number, number];
type Frame = { x: number; y: number; rotation: number };

type TextSpec = {
	text: string;
	offsetX: number;
	offsetY: number;
	width: number;
	height: number;
	fontFamily: StudioFontName;
	fontSize: number;
	bold: boolean;
	align: 'left' | 'center' | 'right';
	lineHeight: number;
	letterSpacing: number;
	middle: boolean;
};

type TextInk = { rects: Rect[]; lineCount: number; capacity: number };

export function estimateTextWidth(
	text: string,
	fontFamily: StudioFontName,
	bold: boolean,
	fontSize: number,
	letterSpacing: number
): number {
	const [regular, heavy, upper] = GLYPH_EM[fontFamily];
	const base = bold ? heavy : regular;
	let glyphs = 0;
	let em = 0;
	for (const ch of text) {
		glyphs += 1;
		const digit = /\d/.test(ch);
		em += base * (digit ? Math.min(upper, 1.2) : ch !== ch.toLowerCase() ? upper : 1);
	}
	return em * fontSize + letterSpacing * glyphs;
}

function wrapParagraph(paragraph: string, maxWidth: number, widthOf: (t: string) => number) {
	const lines: string[] = [];
	let current = '';
	for (const word of paragraph.split(' ')) {
		const candidate = current === '' ? word : `${current} ${word}`;
		if (widthOf(candidate) <= maxWidth) {
			current = candidate;
			continue;
		}
		if (current !== '') lines.push(current);
		let rest = word;
		while (rest.length > 1 && widthOf(rest) > maxWidth) {
			let cut = rest.length - 1;
			while (cut > 1 && widthOf(rest.slice(0, cut)) > maxWidth) cut -= 1;
			lines.push(rest.slice(0, cut));
			rest = rest.slice(cut);
		}
		current = rest;
	}
	lines.push(current);
	return lines;
}

function layoutText(spec: TextSpec, widthSlack = 1): TextInk {
	const lineHeightPx = spec.lineHeight * spec.fontSize;
	const widthOf = (t: string) =>
		estimateTextWidth(t, spec.fontFamily, spec.bold, spec.fontSize, spec.letterSpacing);
	const wrapped = spec.text
		.split(/\r?\n/)
		.flatMap((paragraph) => wrapParagraph(paragraph, spec.width * widthSlack, widthOf));
	const capacity = Math.max(1, Math.floor(spec.height / lineHeightPx));
	const shown = wrapped.slice(0, capacity);
	const top = spec.middle ? (spec.height - shown.length * lineHeightPx) / 2 : 0;
	const inkHeight = spec.fontSize * INK_HEIGHT_RATIO;
	const rects: Rect[] = [];
	shown.forEach((line, i) => {
		const width = Math.min(widthOf(line), spec.width);
		if (width <= 0) return;
		const free = spec.width - width;
		const left = spec.align === 'left' ? 0 : spec.align === 'center' ? free / 2 : free;
		rects.push({
			x: spec.offsetX + left,
			y: spec.offsetY + top + i * lineHeightPx + (lineHeightPx - inkHeight) / 2,
			width,
			height: inkHeight
		});
	});
	return { rects, lineCount: wrapped.length, capacity };
}

function textSpecOf(layer: StudioLayer): TextSpec | null {
	if (layer.type === 'text') {
		return {
			text: layer.text,
			offsetX: 0,
			offsetY: 0,
			width: layer.width,
			height: layer.height,
			fontFamily: layer.fontFamily,
			fontSize: layer.fontSize,
			bold: layer.fontWeight >= 600,
			align: layer.align,
			lineHeight: layer.lineHeight,
			letterSpacing: layer.letterSpacing,
			middle: false
		};
	}
	if (layer.type === 'shape') {
		const label = computeShapeLabel(layer);
		if (!label) return null;
		return {
			text: label.text,
			offsetX: label.x,
			offsetY: label.y,
			width: label.width,
			height: label.height,
			fontFamily: label.fontFamily,
			fontSize: label.fontSize,
			bold: label.fontStyle === 'bold',
			align: 'center',
			lineHeight: 1,
			letterSpacing: 0,
			middle: true
		};
	}
	return null;
}

function toCanvas(frame: Frame, [lx, ly]: Point): Point {
	const rad = (frame.rotation * Math.PI) / 180;
	const cos = Math.cos(rad);
	const sin = Math.sin(rad);
	return [frame.x + lx * cos - ly * sin, frame.y + lx * sin + ly * cos];
}

function toLocal(frame: Frame, [cx, cy]: Point): Point {
	const rad = (frame.rotation * Math.PI) / 180;
	const cos = Math.cos(rad);
	const sin = Math.sin(rad);
	const dx = cx - frame.x;
	const dy = cy - frame.y;
	return [dx * cos + dy * sin, -dx * sin + dy * cos];
}

function sampleRects(rects: Rect[]): Point[] {
	const area = rects.reduce((sum, r) => sum + r.width * r.height, 0);
	const step = Math.max(MIN_SAMPLE_STEP, Math.sqrt(area / MAX_SAMPLES));
	const points: Point[] = [];
	for (const r of rects) {
		const cols = Math.max(1, Math.round(r.width / step));
		const rows = Math.max(1, Math.round(r.height / step));
		for (let i = 0; i < cols; i += 1) {
			for (let j = 0; j < rows; j += 1) {
				points.push([r.x + ((i + 0.5) * r.width) / cols, r.y + ((j + 0.5) * r.height) / rows]);
			}
		}
	}
	return points;
}

function insideRects([lx, ly]: Point, rects: Rect[]): boolean {
	return rects.some((r) => lx >= r.x && lx <= r.x + r.width && ly >= r.y && ly <= r.y + r.height);
}

type Outline = 'rect' | 'ellipse' | 'circle' | 'line';

function outlineOf(shape: StudioShapeType): Outline {
	if (shape === 'ellipse') return 'ellipse';
	if (shape === 'polygon' || shape === 'star') return 'circle';
	if (shape === 'line') return 'line';
	return 'rect';
}

function insideOutline(
	outline: Outline,
	width: number,
	height: number,
	[lx, ly]: Point,
	grow: number
): boolean {
	if (outline === 'rect' || outline === 'line') {
		return lx >= -grow && lx <= width + grow && ly >= -grow && ly <= height + grow;
	}
	const rx = (outline === 'circle' ? Math.min(width, height) : width) / 2 + grow;
	const ry = (outline === 'circle' ? Math.min(width, height) : height) / 2 + grow;
	if (rx <= 0 || ry <= 0) return false;
	return ((lx - width / 2) / rx) ** 2 + ((ly - height / 2) / ry) ** 2 <= 1;
}

function hexAlpha(hex: string): number {
	return hex.length === 9 ? parseInt(hex.slice(7, 9), 16) / 255 : 1;
}

type Hit = 'fill' | 'edge' | null;

function hitLayer(layer: StudioLayer, point: Point): Hit {
	const local = toLocal(layer, point);
	if (layer.type === 'image')
		return insideOutline('rect', layer.width, layer.height, local, 0) ? 'fill' : null;
	if (layer.type !== 'shape') return null;
	const outline = outlineOf(layer.shape);
	if (outline === 'line') {
		const thickness =
			layer.strokeWidth > 0 ? layer.strokeWidth : Math.min(Math.max(layer.height, 2), 12);
		const half = Math.max(thickness, MIN_EDGE_DETECT_WIDTH) / 2;
		const [lx, ly] = local;
		return lx >= 0 && lx <= layer.width && Math.abs(ly - layer.height / 2) <= half ? 'edge' : null;
	}
	const fillOn = hexAlpha(layer.fill) * layer.opacity >= MIN_VISIBLE_ALPHA;
	if (fillOn && insideOutline(outline, layer.width, layer.height, local, 0)) return 'fill';
	const strokeOn =
		layer.stroke !== null &&
		layer.strokeWidth > 0 &&
		hexAlpha(layer.stroke) * layer.opacity >= MIN_VISIBLE_ALPHA;
	if (!strokeOn) return null;
	const half = Math.max(layer.strokeWidth, MIN_EDGE_DETECT_WIDTH) / 2;
	return insideOutline(outline, layer.width, layer.height, local, half) &&
		!insideOutline(outline, layer.width, layer.height, local, -half)
		? 'edge'
		: null;
}

function boundsOf(layer: StudioLayer): Rect {
	const corners = [
		[0, 0],
		[layer.width, 0],
		[layer.width, layer.height],
		[0, layer.height]
	].map(([lx, ly]) => toCanvas(layer, [lx, ly]));
	const xs = corners.map(([x]) => x);
	const ys = corners.map(([, y]) => y);
	return {
		x: Math.min(...xs),
		y: Math.min(...ys),
		width: Math.max(...xs) - Math.min(...xs),
		height: Math.max(...ys) - Math.min(...ys)
	};
}

function rectsTouch(a: Rect, b: Rect): boolean {
	return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

function layerName(layer: StudioLayer): string {
	const named = layer.name ? sanitizePromptLabel(layer.name, 30) : '';
	if (named) return named;
	const text = sanitizePromptLabel(layerPlainText(layer), 30);
	if (text) return text;
	return layer.type === 'shape' ? layer.shape : layer.type;
}

function textName(layer: StudioLayer): string {
	return sanitizePromptLabel(layerPlainText(layer), 30) || layerName(layer);
}

function isShown(layer: StudioLayer): boolean {
	return layer.visible && layer.opacity >= MIN_VISIBLE_ALPHA;
}

type Item = { layer: StudioLayer; index: number; ink: TextInk | null };

export function checkSceneLayout(
	scene: StudioScene,
	options: { max?: number } = {}
): LayoutWarning[] {
	const max = options.max ?? 8;
	const items: Item[] = scene.layers.map((layer, index) => {
		const spec = isShown(layer) ? textSpecOf(layer) : null;
		return { layer, index, ink: spec ? layoutText(spec) : null };
	});
	const overlaps: LayoutWarning[] = [];
	const clipped: LayoutWarning[] = [];
	const outside: LayoutWarning[] = [];
	const canvas: Rect = { x: 0, y: 0, width: scene.width, height: scene.height };

	for (const item of items) {
		const { layer } = item;
		if (!isShown(layer)) continue;
		if (!rectsTouch(boundsOf(layer), canvas)) {
			outside.push({
				code: 'keluar_kanvas',
				layerId: layer.id,
				message: `Layer "${layerName(layer)}" seluruhnya di luar kanvas: pindahkan ke dalam kanvas atau hapus.`
			});
			continue;
		}
		if (!item.ink) continue;
		const spec = textSpecOf(layer);
		const strict = spec ? layoutText(spec, WRAP_SLACK) : item.ink;
		if (strict.lineCount > strict.capacity) {
			clipped.push({
				code: 'terpotong',
				layerId: layer.id,
				message: `Teks "${textName(layer)}" butuh sekitar ${item.ink.lineCount} baris tetapi kotaknya hanya muat ${item.ink.capacity}: besarkan tinggi atau lebar kotak, atau kecilkan huruf.`
			});
		}
		const spills = item.ink.rects.some((rect) =>
			[
				[rect.x, rect.y],
				[rect.x + rect.width, rect.y + rect.height]
			].some(([lx, ly]) => {
				const [cx, cy] = toCanvas(layer, [lx, ly]);
				return (
					cx < -CANVAS_TOLERANCE ||
					cy < -CANVAS_TOLERANCE ||
					cx > scene.width + CANVAS_TOLERANCE ||
					cy > scene.height + CANVAS_TOLERANCE
				);
			})
		);
		if (spills) {
			outside.push({
				code: 'keluar_kanvas',
				layerId: layer.id,
				message: `Teks "${textName(layer)}" keluar dari kanvas: geser atau kecilkan agar utuh.`
			});
		}
	}

	const inkItems = items.filter((item) => item.ink && item.ink.rects.length > 0);
	for (const target of inkItems) {
		const ink = target.ink as TextInk;
		const samples = sampleRects(ink.rects);
		const canvasSamples = samples.map((p) => toCanvas(target.layer, p));
		const inkBounds = ink.rects.map((rect) => {
			const corners = [
				[rect.x, rect.y],
				[rect.x + rect.width, rect.y + rect.height]
			].map(([lx, ly]) => toCanvas(target.layer, [lx, ly]));
			return {
				x: Math.min(corners[0][0], corners[1][0]),
				y: Math.min(corners[0][1], corners[1][1]),
				width: Math.abs(corners[1][0] - corners[0][0]),
				height: Math.abs(corners[1][1] - corners[0][1])
			};
		});
		for (const other of items) {
			if (other === target || !isShown(other.layer)) continue;
			const above = other.index > target.index;
			const otherBounds = boundsOf(other.layer);
			if (!inkBounds.some((b) => rectsTouch(b, otherBounds))) continue;
			if (other.layer.type === 'text') continue;
			let fill = 0;
			let edge = 0;
			for (const point of canvasSamples) {
				const hit = hitLayer(other.layer, point);
				if (hit === 'fill') fill += 1;
				else if (hit === 'edge') edge += 1;
			}
			const limit = other.layer.type === 'image' ? IMAGE_COVERAGE_LIMIT : FILL_COVERAGE_LIMIT;
			const covered = fill / canvasSamples.length;
			const crosses = edge >= EDGE_HIT_LIMIT;
			if (above && (covered >= limit || crosses)) {
				const percent = Math.round(((fill + edge) / canvasSamples.length) * 100);
				overlaps.push({
					code: 'menimpa',
					layerId: other.layer.id,
					targetId: target.layer.id,
					message: `Layer "${layerName(other.layer)}" menimpa teks "${textName(target.layer)}" (sekitar ${percent}% tertutup): pindahkan, kecilkan, atau taruh di bawah teks.`
				});
			} else if (!above && crosses && other.layer.type === 'shape') {
				overlaps.push({
					code: 'menimpa',
					layerId: other.layer.id,
					targetId: target.layer.id,
					message: `Garis atau cincin "${layerName(other.layer)}" memotong teks "${textName(target.layer)}": geser hiasan itu ke ruang kosong.`
				});
			}
		}
	}

	for (let a = 0; a < inkItems.length; a += 1) {
		for (let b = a + 1; b < inkItems.length; b += 1) {
			const first = inkItems[a];
			const second = inkItems[b];
			if (first.layer.type !== 'text' || second.layer.type !== 'text') continue;
			const firstInk = (first.ink as TextInk).rects;
			const secondInk = (second.ink as TextInk).rects;
			const share = (from: Item, fromInk: Rect[], to: Item, toInk: Rect[]) => {
				const points = sampleRects(fromInk);
				const inside = points.filter((p) =>
					insideRects(toLocal(to.layer, toCanvas(from.layer, p)), toInk)
				).length;
				return inside / points.length;
			};
			const overlap = Math.max(
				share(first, firstInk, second, secondInk),
				share(second, secondInk, first, firstInk)
			);
			if (overlap >= TEXT_COVERAGE_LIMIT) {
				overlaps.push({
					code: 'bertabrakan',
					layerId: first.layer.id,
					targetId: second.layer.id,
					message: `Teks "${textName(first.layer)}" bertabrakan dengan teks "${textName(second.layer)}" (sekitar ${Math.round(overlap * 100)}%): beri jarak atau hapus salah satunya.`
				});
			}
		}
	}

	const all = [...overlaps, ...clipped, ...outside];
	if (all.length <= max) return all;
	const rest = all.length - (max - 1);
	return [
		...all.slice(0, max - 1),
		{
			code: 'lainnya',
			layerId: all[max - 1].layerId,
			message: `Masih ada ${rest} peringatan tata letak lain; perbaiki yang di atas dulu lalu periksa lagi.`
		}
	];
}
