import type { StudioLayer, StudioScene } from './scene.ts';
import { formatPrice, readableOn, type PosterTemplate, type SlotValues } from './templates.ts';

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

function pickColor(value: unknown, fallback: string): string {
	return typeof value === 'string' && HEX_COLOR.test(value) ? value.toUpperCase() : fallback;
}

export function convertLegacyPosterToScene(
	template: PosterTemplate,
	values: SlotValues,
	options?: {
		priceIdr?: number | null;
		includeFile?: boolean;
		includeProductLink?: boolean;
	}
): StudioScene {
	const { layout, width, height } = template;
	const backgroundColor = pickColor(values.warnaLatar, '#F6F1E7');
	const accentColor = pickColor(values.warnaAksen, '#B3261E');
	const titleColor = readableOn(backgroundColor, '#FFFFFF', '#1B1B1B');
	const subtitleColor = readableOn(backgroundColor, '#D9D9D9', '#4A4A4A');
	const margin = 80;
	const innerWidth = width - margin * 2;
	const layers: StudioLayer[] = [];

	layers.push({
		id: crypto.randomUUID(),
		name: 'Latar foto',
		type: 'shape',
		shape: 'rect',
		x: 0,
		y: 0,
		width,
		height: layout.photoHeight,
		rotation: 0,
		opacity: 1,
		locked: false,
		visible: true,
		fill: accentColor,
		stroke: null,
		strokeWidth: 0,
		cornerRadius: 0
	});

	const foto = values.foto;
	if (
		(options?.includeFile ?? true) &&
		foto &&
		typeof foto === 'object' &&
		'fileId' in foto &&
		typeof foto.fileId === 'string'
	) {
		layers.push({
			id: crypto.randomUUID(),
			name: 'Foto produk',
			type: 'image',
			x: 0,
			y: 0,
			width,
			height: layout.photoHeight,
			rotation: 0,
			opacity: 1,
			locked: false,
			visible: true,
			fileId: foto.fileId,
			fit: 'cover',
			cornerRadius: 0
		});
	}

	const judul = typeof values.judul === 'string' && values.judul.trim() ? values.judul.trim() : '';
	if (judul) {
		layers.push({
			id: crypto.randomUUID(),
			name: 'Judul',
			type: 'text',
			x: margin,
			y: layout.titleY,
			width: innerWidth,
			height: Math.max(88, Math.round(layout.titleSize * 2.2)),
			rotation: 0,
			opacity: 1,
			locked: false,
			visible: true,
			text: judul,
			fontFamily: 'Plus Jakarta Sans',
			fontSize: layout.titleSize,
			fontWeight: 700,
			fill: titleColor,
			align: 'left',
			lineHeight: 1.2,
			letterSpacing: 0
		});
	}

	const subjudul =
		typeof values.subjudul === 'string' && values.subjudul.trim() ? values.subjudul.trim() : '';
	if (subjudul) {
		layers.push({
			id: crypto.randomUUID(),
			name: 'Keterangan',
			type: 'text',
			x: margin,
			y: layout.subtitleY,
			width: innerWidth,
			height: Math.max(60, Math.round(layout.subtitleSize * 2.6)),
			rotation: 0,
			opacity: 1,
			locked: false,
			visible: true,
			text: subjudul,
			fontFamily: 'Inter',
			fontSize: layout.subtitleSize,
			fontWeight: 400,
			fill: subtitleColor,
			align: 'left',
			lineHeight: 1.3,
			letterSpacing: 0
		});
	}

	const hargaVal = values.harga;
	const productId =
		hargaVal && typeof hargaVal === 'object' && 'productId' in hargaVal
			? hargaVal.productId
			: undefined;
	const priceValue = options?.priceIdr;
	if (typeof priceValue === 'number' && Number.isFinite(priceValue)) {
		layers.push({
			id: crypto.randomUUID(),
			name: 'Harga',
			type: 'text',
			x: margin,
			y: layout.priceY,
			width: innerWidth,
			height: Math.max(80, Math.round(layout.priceSize * 1.35)),
			rotation: 0,
			opacity: 1,
			locked: false,
			visible: true,
			text: formatPrice(priceValue),
			fontFamily: 'Plus Jakarta Sans',
			fontSize: layout.priceSize,
			fontWeight: 700,
			fill: accentColor,
			align: 'left',
			lineHeight: 1.15,
			letterSpacing: 0,
			...(options?.includeProductLink !== false && productId ? { productId } : {})
		});
	}

	return {
		schemaVersion: 1,
		width,
		height,
		background: { color: backgroundColor },
		layers
	};
}
