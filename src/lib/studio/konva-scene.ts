import { resolveStudioFontStyle } from './fonts.ts';
import type {
	StudioFontName,
	StudioImageLayer,
	StudioShapeLayer,
	StudioTextLayer
} from './scene.ts';
import { ARROW_RIGHT_PATH, badgeLabelForShape, badgeTextColor } from './shapes.ts';

export type ImageBoxLayout = {
	drawWidth: number;
	drawHeight: number;
	offsetX: number;
	offsetY: number;
	cornerRadius: number;
};

export function computeImageBox(
	layer: Pick<StudioImageLayer, 'width' | 'height' | 'fit' | 'cornerRadius'>,
	imgWidth: number,
	imgHeight: number
): ImageBoxLayout {
	const cornerRadius = Math.min(layer.cornerRadius, layer.width / 2, layer.height / 2);
	const scale =
		layer.fit === 'contain'
			? Math.min(layer.width / imgWidth, layer.height / imgHeight)
			: Math.max(layer.width / imgWidth, layer.height / imgHeight);
	const drawWidth = imgWidth * scale;
	const drawHeight = imgHeight * scale;
	return {
		drawWidth,
		drawHeight,
		offsetX: (layer.width - drawWidth) / 2,
		offsetY: (layer.height - drawHeight) / 2,
		cornerRadius
	};
}

export function clipRoundedRect(
	ctx: {
		rect: (x: number, y: number, w: number, h: number) => void;
		beginPath: () => void;
		moveTo: (x: number, y: number) => void;
		lineTo: (x: number, y: number) => void;
		quadraticCurveTo: (cx: number, cy: number, x: number, y: number) => void;
		closePath: () => void;
	},
	width: number,
	height: number,
	radius: number
) {
	if (radius <= 0) {
		ctx.rect(0, 0, width, height);
		return;
	}
	ctx.beginPath();
	ctx.moveTo(radius, 0);
	ctx.lineTo(width - radius, 0);
	ctx.quadraticCurveTo(width, 0, width, radius);
	ctx.lineTo(width, height - radius);
	ctx.quadraticCurveTo(width, height, width - radius, height);
	ctx.lineTo(radius, height);
	ctx.quadraticCurveTo(0, height, 0, height - radius);
	ctx.lineTo(0, radius);
	ctx.quadraticCurveTo(0, 0, radius, 0);
	ctx.closePath();
}

export function computeTextConfig(layer: StudioTextLayer) {
	return {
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
		wrap: 'word' as const
	};
}

export type ShapeLabelSpec = {
	text: string;
	x: number;
	y: number;
	width: number;
	height: number;
	fontFamily: StudioFontName;
	fontSize: number;
	fontStyle: 'bold' | 'normal';
	fill: string;
	align: 'center';
	verticalAlign: 'middle';
	wrap: 'word';
};

export function computeShapeLabel(layer: StudioShapeLayer): ShapeLabelSpec | null {
	const customText = typeof layer.label === 'string' && layer.label.trim() ? layer.label : null;
	const fallbackText = badgeLabelForShape(layer.shape);
	const text = customText ?? fallbackText;
	if (!text) return null;

	const isDefaultBadge = !customText && Boolean(fallbackText);
	const defaultSize = isDefaultBadge
		? Math.max(10, Math.round(layer.height * 0.44))
		: Math.max(12, Math.min(72, Math.round(Math.min(layer.width * 0.22, layer.height * 0.36))));
	const fontSize = layer.labelFontSize ?? defaultSize;
	const fontFamily = layer.labelFontFamily ?? 'Plus Jakarta Sans';
	const fill =
		layer.labelColor ?? (layer.shape === 'line' ? '#1B1B1B' : badgeTextColor(layer.fill));
	const padX = Math.round(layer.width * 0.06);

	return {
		text,
		x: padX,
		y: 0,
		width: Math.max(1, layer.width - padX * 2),
		height: Math.max(1, layer.height),
		fontFamily,
		fontSize,
		fontStyle: resolveStudioFontStyle(fontFamily, 700),
		fill,
		align: 'center',
		verticalAlign: 'middle',
		wrap: 'word'
	};
}

export type ShapeRenderSpec =
	| {
			kind: 'rect';
			width: number;
			height: number;
			fill: string;
			stroke?: string;
			strokeWidth: number;
			cornerRadius: number;
	  }
	| {
			kind: 'ellipse';
			x: number;
			y: number;
			radiusX: number;
			radiusY: number;
			fill: string;
			stroke?: string;
			strokeWidth: number;
	  }
	| {
			kind: 'line';
			points: number[];
			stroke: string;
			strokeWidth: number;
	  }
	| {
			kind: 'polygon';
			x: number;
			y: number;
			sides: number;
			radius: number;
			fill: string;
			stroke?: string;
			strokeWidth: number;
	  }
	| {
			kind: 'star';
			x: number;
			y: number;
			innerRadius: number;
			outerRadius: number;
			fill: string;
			stroke?: string;
			strokeWidth: number;
	  }
	| {
			kind: 'path';
			data: string;
			scaleX: number;
			scaleY: number;
			fill: string;
			stroke?: string;
			strokeWidth: number;
	  };

export function computeShapeSpec(layer: StudioShapeLayer): ShapeRenderSpec {
	const stroke = layer.stroke ?? undefined;
	const strokeWidth = layer.stroke ? layer.strokeWidth : 0;

	switch (layer.shape) {
		case 'rect':
			return {
				kind: 'rect',
				width: layer.width,
				height: layer.height,
				fill: layer.fill,
				stroke,
				strokeWidth,
				cornerRadius: layer.cornerRadius
			};
		case 'ellipse':
			return {
				kind: 'ellipse',
				x: layer.width / 2,
				y: layer.height / 2,
				radiusX: layer.width / 2,
				radiusY: layer.height / 2,
				fill: layer.fill,
				stroke,
				strokeWidth
			};
		case 'line':
			return {
				kind: 'line',
				points: [0, layer.height / 2, layer.width, layer.height / 2],
				stroke: layer.stroke ?? layer.fill,
				strokeWidth: strokeWidth > 0 ? strokeWidth : Math.max(2, Math.min(layer.height, 12))
			};
		case 'polygon':
			return {
				kind: 'polygon',
				x: layer.width / 2,
				y: layer.height / 2,
				sides: layer.sides ?? 6,
				radius: Math.min(layer.width, layer.height) / 2,
				fill: layer.fill,
				stroke,
				strokeWidth
			};
		case 'star': {
			const outer = Math.min(layer.width, layer.height) / 2;
			return {
				kind: 'star',
				x: layer.width / 2,
				y: layer.height / 2,
				innerRadius: outer * 0.44,
				outerRadius: outer,
				fill: layer.fill,
				stroke,
				strokeWidth
			};
		}
		case 'arrow_right':
			return {
				kind: 'path',
				data: ARROW_RIGHT_PATH,
				scaleX: layer.width / 100,
				scaleY: layer.height / 100,
				fill: layer.fill,
				stroke,
				strokeWidth
			};
		case 'price_box':
		case 'badge_promo':
		case 'badge_diskon':
		case 'badge_baru':
		case 'badge_halal': {
			const pillRadius =
				layer.cornerRadius > 0
					? Math.min(layer.cornerRadius, Math.min(layer.width, layer.height) / 2)
					: Math.round(Math.min(layer.width, layer.height) * 0.25);
			return {
				kind: 'rect',
				width: layer.width,
				height: layer.height,
				fill: layer.fill,
				stroke,
				strokeWidth,
				cornerRadius: pillRadius
			};
		}
	}
}
