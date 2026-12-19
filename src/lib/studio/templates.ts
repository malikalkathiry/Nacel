export type SlotKind = 'text' | 'price' | 'image' | 'color';

export type SlotSpec = {
	key: string;
	label: string;
	kind: SlotKind;
	required: boolean;
	maxLength?: number;
	fallback?: string;
};

export type Layout = {
	photoHeight: number;
	titleY: number;
	subtitleY: number;
	priceY: number;
	titleSize: number;
	subtitleSize: number;
	priceSize: number;
};

export type PosterTemplate = {
	key: string;
	name: string;
	description: string;
	width: number;
	height: number;
	layout: Layout;
	slots: SlotSpec[];
};

export type SlotValue = string | { productId: string } | { fileId: string };
export type SlotValues = Record<string, SlotValue>;

export const uploadLimits = { maxBytes: 2 * 1024 * 1024, maxFilesPerWorkspace: 10 };

const sharedSlots: SlotSpec[] = [
	{ key: 'judul', label: 'Judul', kind: 'text', required: true, maxLength: 80 },
	{ key: 'subjudul', label: 'Keterangan', kind: 'text', required: false, maxLength: 140 },
	{ key: 'harga', label: 'Produk untuk harga', kind: 'price', required: true },
	{ key: 'foto', label: 'Foto', kind: 'image', required: false },
	{ key: 'warnaLatar', label: 'Warna latar', kind: 'color', required: false, fallback: '#F6F1E7' },
	{ key: 'warnaAksen', label: 'Warna aksen', kind: 'color', required: false, fallback: '#B3261E' }
];

export const posterTemplates: PosterTemplate[] = [
	{
		key: 'promo-feed',
		name: 'Promo produk (feed 1080×1350)',
		description: 'Foto di atas, judul, keterangan, dan harga di bawah.',
		width: 1080,
		height: 1350,
		layout: {
			photoHeight: 740,
			titleY: 780,
			subtitleY: 1010,
			priceY: 1160,
			titleSize: 88,
			subtitleSize: 40,
			priceSize: 120
		},
		slots: sharedSlots
	},
	{
		key: 'promo-story',
		name: 'Promo produk (story 1080×1920)',
		description: 'Susunan tegak untuk story; teks di area aman.',
		width: 1080,
		height: 1920,
		layout: {
			photoHeight: 960,
			titleY: 1010,
			subtitleY: 1290,
			priceY: 1440,
			titleSize: 96,
			subtitleSize: 44,
			priceSize: 130
		},
		slots: sharedSlots
	}
];

export const findTemplate = (key: string) => posterTemplates.find((t) => t.key === key);

export const aspectOf = (key: string) => {
	const template = findTemplate(key);
	return template ? `${template.width} / ${template.height}` : '4 / 5';
};

const colorPattern = /^#[0-9a-fA-F]{6}$/;
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function slotProblem(spec: SlotSpec, value: unknown): boolean {
	if (spec.kind === 'text')
		return (
			typeof value !== 'string' ||
			value.trim().length === 0 ||
			value.length > (spec.maxLength ?? 200)
		);
	if (spec.kind === 'color') return typeof value !== 'string' || !colorPattern.test(value);
	const field = spec.kind === 'price' ? 'productId' : 'fileId';
	return (
		!isRecord(value) ||
		Object.keys(value).length !== 1 ||
		typeof value[field] !== 'string' ||
		!uuidPattern.test(value[field])
	);
}

export function invalidSlotKeys(template: PosterTemplate, values: Record<string, unknown>) {
	const known = new Set(template.slots.map((slot) => slot.key));
	const unknown = Object.keys(values).filter((key) => !known.has(key));
	const bad = template.slots
		.filter((slot) => {
			const value = values[slot.key];
			if (value === undefined) return slot.required;
			return slotProblem(slot, value);
		})
		.map((slot) => slot.key);
	return [...unknown, ...bad];
}

export function readableOn(background: string, light: string, dark: string) {
	const channel = (offset: number) => {
		const value = parseInt(background.slice(offset, offset + 2), 16) / 255;
		return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	};
	const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
	return luminance > 0.4 ? dark : light;
}

export const formatPrice = (value: number) => `Rp ${new Intl.NumberFormat('id-ID').format(value)}`;

export type RenderInput = {
	values: SlotValues;
	prices: Record<string, number>;
};

type Props = Record<string, unknown>;

const textNode = (
	name: string,
	text: string,
	x: number,
	y: number,
	width: number,
	props: Props
) => ({ type: 'text', name, text, x, y, width, props });

const textValue = (value: SlotValue | undefined) => (typeof value === 'string' ? value : '');

export function buildCreateCommand(template: PosterTemplate, input: RenderInput) {
	const { layout, width, height } = template;
	const color = (key: string) => {
		const spec = template.slots.find((slot) => slot.key === key);
		const value = input.values[key];
		return typeof value === 'string' ? value : (spec?.fallback ?? '#000000');
	};
	const margin = 80;
	const inner = width - margin * 2;
	const subtitle = input.values.subjudul;
	const background = color('warnaLatar');
	const titleColor = readableOn(background, '#FFFFFF', '#1B1B1B');
	const subtitleColor = readableOn(background, '#D9D9D9', '#4A4A4A');
	const priceIdr = input.prices.harga;
	const children = [
		{
			type: 'rectangle',
			name: 'slot:foto',
			x: 0,
			y: 0,
			width,
			height: layout.photoHeight,
			props: { fills: [color('warnaAksen')] }
		},
		textNode('slot:judul', textValue(input.values.judul), margin, layout.titleY, inner, {
			fontSize: layout.titleSize,
			fontWeight: 700,
			fills: [titleColor]
		}),
		...(typeof subtitle === 'string'
			? [
					textNode('slot:subjudul', subtitle, margin, layout.subtitleY, inner, {
						fontSize: layout.subtitleSize,
						fontWeight: 400,
						fills: [subtitleColor]
					})
				]
			: []),
		textNode('slot:harga', formatPrice(priceIdr), margin, layout.priceY, inner, {
			fontSize: layout.priceSize,
			fontWeight: 800,
			fills: [color('warnaAksen')]
		})
	];
	return {
		command: 'node.create',
		params: {
			type: 'frame',
			name: template.name,
			x: 0,
			y: 0,
			width,
			height,
			props: { fills: [color('warnaLatar')], clipsContent: true },
			children
		}
	};
}

export type CreatedIds = { frame: number; children: Record<string, number> };

export function readCreatedIds(template: PosterTemplate, input: RenderInput, result: unknown) {
	const order = ['slot:foto', 'slot:judul'];
	if (typeof input.values.subjudul === 'string') order.push('slot:subjudul');
	order.push('slot:harga');
	const tree = result as { id: number; children: { id: number }[] };
	const children: Record<string, number> = {};
	order.forEach((name, index) => {
		children[name] = tree.children[index].id;
	});
	return { frame: tree.id, children } satisfies CreatedIds;
}

export function buildFinishCommands(
	ids: CreatedIds,
	photoPath: string | null,
	template: PosterTemplate
) {
	const fitted = ['slot:judul', 'slot:subjudul']
		.map((name) => ids.children[name])
		.filter((id): id is number => id !== undefined);
	return [
		...(photoPath
			? [
					{
						command: 'image.place',
						params: { path: photoPath, target: ids.children['slot:foto'], mode: 'fill' }
					}
				]
			: []),
		{
			command: 'text.fit',
			params: {
				ids: fitted,
				maxLines: 2,
				minSize: Math.round(template.layout.subtitleSize * 0.8)
			}
		},
		{ command: 'text.fit', params: { ids: [ids.children['slot:harga']], maxLines: 1 } }
	];
}
