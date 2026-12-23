import { z } from 'zod';

export const STUDIO_LIMITS = {
	minWidth: 512,
	maxWidth: 2160,
	minHeight: 512,
	maxHeight: 2160,
	maxTotalPixels: 4_665_600,
	maxLayers: 100,
	maxOpsPerBatch: 32,
	maxTextLength: 2000,
	maxSceneBytes: 524_288,
	maxImageBytes: 2_097_152,
	maxDesignImageBytes: 10_485_760,
	minCoord: -4320,
	maxCoord: 4320,
	minLayerSize: 1,
	maxLayerSize: 4320
} as const;

export const STUDIO_FONT_NAMES = [
	'Inter',
	'Plus Jakarta Sans',
	'Montserrat',
	'Poppins',
	'Bebas Neue',
	'Playfair Display',
	'Lora',
	'Caveat',
	'Pacifico',
	'JetBrains Mono'
] as const;

export type StudioFontName = (typeof STUDIO_FONT_NAMES)[number];

export const STUDIO_SHAPE_TYPES = [
	'rect',
	'ellipse',
	'line',
	'polygon',
	'badge_promo',
	'badge_diskon',
	'badge_baru',
	'badge_halal',
	'arrow_right',
	'star',
	'price_box'
] as const;

export type StudioShapeType = (typeof STUDIO_SHAPE_TYPES)[number];

export const STUDIO_PALETTES = [
	{
		key: 'hangat',
		label: 'Hangat',
		colors: ['#F6F1E7', '#B3261E', '#E07A5F', '#3D405B', '#F2CC8F']
	},
	{
		key: 'dingin',
		label: 'Dingin',
		colors: ['#EEF4F8', '#1D4ED8', '#0EA5E9', '#0F172A', '#BAE6FD']
	},
	{
		key: 'netral',
		label: 'Netral',
		colors: ['#FAFAF9', '#1C1917', '#57534E', '#D6D3D1', '#F59E0B']
	},
	{
		key: 'promo',
		label: 'Promo',
		colors: ['#FFF7ED', '#DC2626', '#FACC15', '#111827', '#FFFFFF']
	},
	{
		key: 'pastel',
		label: 'Pastel',
		colors: ['#FDF2F8', '#BE185D', '#A7F3D0', '#374151', '#FDE68A']
	}
] as const;

const hexColorPattern = /^#[0-9a-fA-F]{6}(?:[0-9a-fA-F]{2})?$/;

export const hexColorSchema = z
	.string()
	.regex(hexColorPattern, { message: 'Warna harus berupa hex #RRGGBB atau #RRGGBBAA' });

const finiteRange = (min: number, max: number) => z.number().finite().min(min).max(max);

const safePlainText = z
	.string()
	.min(1)
	.max(STUDIO_LIMITS.maxTextLength)
	.refine((value) => !value.includes('\u0000') && value.trim().length > 0, {
		message: 'Teks tidak boleh kosong'
	});

const baseLayerFields = {
	id: z.uuid(),
	name: z.string().trim().min(1).max(80).optional(),
	x: finiteRange(STUDIO_LIMITS.minCoord, STUDIO_LIMITS.maxCoord),
	y: finiteRange(STUDIO_LIMITS.minCoord, STUDIO_LIMITS.maxCoord),
	width: finiteRange(STUDIO_LIMITS.minLayerSize, STUDIO_LIMITS.maxLayerSize),
	height: finiteRange(STUDIO_LIMITS.minLayerSize, STUDIO_LIMITS.maxLayerSize),
	rotation: finiteRange(-360, 360).default(0),
	opacity: finiteRange(0, 1).default(1),
	locked: z.boolean().default(false),
	visible: z.boolean().default(true)
};

export const textLayerSchema = z
	.object({
		...baseLayerFields,
		type: z.literal('text'),
		text: safePlainText,
		fontFamily: z.enum(STUDIO_FONT_NAMES),
		fontSize: finiteRange(8, 400),
		fontWeight: z
			.union([z.literal(400), z.literal(500), z.literal(600), z.literal(700), z.literal(800)])
			.default(400),
		fill: hexColorSchema,
		align: z.enum(['left', 'center', 'right']).default('left'),
		lineHeight: finiteRange(0.8, 3).default(1.2),
		letterSpacing: finiteRange(-10, 100).default(0),
		productId: z.uuid().optional()
	})
	.strict();

export const imageLayerSchema = z
	.object({
		...baseLayerFields,
		type: z.literal('image'),
		fileId: z.uuid(),
		fit: z.enum(['cover', 'contain']).default('cover'),
		cornerRadius: finiteRange(0, 500).default(0)
	})
	.strict();

export const shapeLayerSchema = z
	.object({
		...baseLayerFields,
		type: z.literal('shape'),
		shape: z.enum(STUDIO_SHAPE_TYPES),
		fill: hexColorSchema,
		stroke: hexColorSchema.nullable().default(null),
		strokeWidth: finiteRange(0, 100).default(0),
		cornerRadius: finiteRange(0, 500).default(0),
		sides: z.number().int().min(3).max(12).optional(),
		label: safePlainText.optional(),
		labelFontFamily: z.enum(STUDIO_FONT_NAMES).optional(),
		labelFontSize: finiteRange(8, 400).optional(),
		labelColor: hexColorSchema.optional()
	})
	.strict();

export const studioLayerSchema = z.discriminatedUnion('type', [
	textLayerSchema,
	imageLayerSchema,
	shapeLayerSchema
]);

export type StudioLayer = z.infer<typeof studioLayerSchema>;
export type StudioTextLayer = z.infer<typeof textLayerSchema>;
export type StudioImageLayer = z.infer<typeof imageLayerSchema>;
export type StudioShapeLayer = z.infer<typeof shapeLayerSchema>;

export const studioSceneSchema = z
	.object({
		schemaVersion: z.literal(1),
		width: z.number().int().min(STUDIO_LIMITS.minWidth).max(STUDIO_LIMITS.maxWidth),
		height: z.number().int().min(STUDIO_LIMITS.minHeight).max(STUDIO_LIMITS.maxHeight),
		background: z
			.object({
				color: hexColorSchema
			})
			.strict(),
		layers: z.array(studioLayerSchema).max(STUDIO_LIMITS.maxLayers)
	})
	.strict()
	.superRefine((scene, ctx) => {
		if (scene.width * scene.height > STUDIO_LIMITS.maxTotalPixels) {
			ctx.addIssue({
				code: 'custom',
				path: ['width'],
				message: `Total piksel kanvas melebihi ${STUDIO_LIMITS.maxTotalPixels}`
			});
		}
		const seen = new Set<string>();
		for (let i = 0; i < scene.layers.length; i += 1) {
			const id = scene.layers[i].id;
			if (seen.has(id)) {
				ctx.addIssue({
					code: 'custom',
					path: ['layers', i, 'id'],
					message: 'ID layer duplikat'
				});
			}
			seen.add(id);
		}
		const bytes = new TextEncoder().encode(JSON.stringify(scene)).length;
		if (bytes > STUDIO_LIMITS.maxSceneBytes) {
			ctx.addIssue({
				code: 'custom',
				path: ['layers'],
				message: `Ukuran scene melebihi ${STUDIO_LIMITS.maxSceneBytes} byte`
			});
		}
	});

export type StudioScene = z.infer<typeof studioSceneSchema>;

const layerPatchSchema = z
	.object({
		name: z.string().trim().min(1).max(80).optional(),
		x: finiteRange(STUDIO_LIMITS.minCoord, STUDIO_LIMITS.maxCoord).optional(),
		y: finiteRange(STUDIO_LIMITS.minCoord, STUDIO_LIMITS.maxCoord).optional(),
		width: finiteRange(STUDIO_LIMITS.minLayerSize, STUDIO_LIMITS.maxLayerSize).optional(),
		height: finiteRange(STUDIO_LIMITS.minLayerSize, STUDIO_LIMITS.maxLayerSize).optional(),
		rotation: finiteRange(-360, 360).optional(),
		opacity: finiteRange(0, 1).optional(),
		locked: z.boolean().optional(),
		visible: z.boolean().optional(),
		text: safePlainText.optional(),
		fontFamily: z.enum(STUDIO_FONT_NAMES).optional(),
		fontSize: finiteRange(8, 400).optional(),
		fontWeight: z
			.union([z.literal(400), z.literal(500), z.literal(600), z.literal(700), z.literal(800)])
			.optional(),
		fill: hexColorSchema.optional(),
		align: z.enum(['left', 'center', 'right']).optional(),
		lineHeight: finiteRange(0.8, 3).optional(),
		letterSpacing: finiteRange(-10, 100).optional(),
		productId: z.uuid().nullable().optional(),
		fileId: z.uuid().optional(),
		fit: z.enum(['cover', 'contain']).optional(),
		cornerRadius: finiteRange(0, 500).optional(),
		shape: z.enum(STUDIO_SHAPE_TYPES).optional(),
		stroke: hexColorSchema.nullable().optional(),
		strokeWidth: finiteRange(0, 100).optional(),
		sides: z.number().int().min(3).max(12).nullable().optional(),
		label: safePlainText.nullable().optional(),
		labelFontFamily: z.enum(STUDIO_FONT_NAMES).nullable().optional(),
		labelFontSize: finiteRange(8, 400).nullable().optional(),
		labelColor: hexColorSchema.nullable().optional()
	})
	.strict()
	.refine((patch) => Object.keys(patch).length > 0, {
		message: 'Perubahan layer tidak boleh kosong'
	});

export const studioOpSchema = z.discriminatedUnion('op', [
	z
		.object({
			op: z.literal('set_canvas'),
			width: z.number().int().min(STUDIO_LIMITS.minWidth).max(STUDIO_LIMITS.maxWidth),
			height: z.number().int().min(STUDIO_LIMITS.minHeight).max(STUDIO_LIMITS.maxHeight)
		})
		.strict(),
	z
		.object({
			op: z.literal('set_background'),
			color: hexColorSchema
		})
		.strict(),
	z
		.object({
			op: z.literal('add_layer'),
			layer: studioLayerSchema,
			index: z.number().int().min(0).max(STUDIO_LIMITS.maxLayers).optional()
		})
		.strict(),
	z
		.object({
			op: z.literal('update_layer'),
			layerId: z.uuid(),
			patch: layerPatchSchema
		})
		.strict(),
	z
		.object({
			op: z.literal('move_layer'),
			layerId: z.uuid(),
			x: finiteRange(STUDIO_LIMITS.minCoord, STUDIO_LIMITS.maxCoord),
			y: finiteRange(STUDIO_LIMITS.minCoord, STUDIO_LIMITS.maxCoord),
			width: finiteRange(STUDIO_LIMITS.minLayerSize, STUDIO_LIMITS.maxLayerSize).optional(),
			height: finiteRange(STUDIO_LIMITS.minLayerSize, STUDIO_LIMITS.maxLayerSize).optional(),
			rotation: finiteRange(-360, 360).optional()
		})
		.strict(),
	z
		.object({
			op: z.literal('delete_layer'),
			layerId: z.uuid()
		})
		.strict(),
	z
		.object({
			op: z.literal('reorder_layer'),
			layerId: z.uuid(),
			toIndex: z
				.number()
				.int()
				.min(0)
				.max(STUDIO_LIMITS.maxLayers - 1)
		})
		.strict(),
	z
		.object({
			op: z.literal('replace_scene'),
			scene: studioSceneSchema
		})
		.strict()
]);

export const studioOpsBatchSchema = z
	.array(studioOpSchema)
	.min(1)
	.max(STUDIO_LIMITS.maxOpsPerBatch);

export type StudioOp = z.infer<typeof studioOpSchema>;

const COMPACT_DROP_KEYS = new Set([
	'$schema',
	'default',
	'title',
	'description',
	'minLength',
	'maxLength',
	'minimum',
	'maximum',
	'pattern',
	'format',
	'minItems',
	'maxItems',
	'additionalProperties'
]);

function compactToolJsonSchema(node: unknown): unknown {
	if (Array.isArray(node)) return node.map(compactToolJsonSchema);
	if (!node || typeof node !== 'object') return node;
	const record = node as Record<string, unknown>;
	if (
		Array.isArray(record.anyOf) &&
		record.anyOf.length > 1 &&
		record.anyOf.every(
			(item) =>
				item !== null &&
				typeof item === 'object' &&
				'const' in item &&
				(item as { type?: unknown }).type === (record.anyOf as Array<{ type?: unknown }>)[0]?.type
		)
	) {
		const items = record.anyOf as Array<{ type: unknown; const: unknown }>;
		return { type: items[0].type, enum: items.map((item) => item.const) };
	}
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(record)) {
		if (COMPACT_DROP_KEYS.has(key)) continue;
		out[key] = compactToolJsonSchema(value);
	}
	return out;
}

const UUID_PROPERTY_KEYS = new Set(['id', 'layerId']);
const UUID_HINT = 'id, layerId: UUID v4 baru (bukan layer-1)';

function markUuidProperties(node: unknown): unknown {
	if (Array.isArray(node)) return node.map(markUuidProperties);
	if (!node || typeof node !== 'object') return node;
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(node)) {
		out[key] =
			UUID_PROPERTY_KEYS.has(key) && JSON.stringify(value) === '{"type":"string"}'
				? { type: 'string', format: 'uuid' }
				: markUuidProperties(value);
	}
	return out;
}

export function buildStudioOpsJsonSchema(): Record<string, unknown> {
	const raw = z.toJSONSchema(studioOpsBatchSchema, {
		io: 'input',
		unrepresentable: 'any'
	}) as Record<string, unknown>;
	const compact = markUuidProperties(compactToolJsonSchema(raw)) as Record<string, unknown>;
	return { ...compact, description: UUID_HINT };
}

export function createDefaultScene(
	options: { width?: number; height?: number; backgroundColor?: string } = {}
): StudioScene {
	return studioSceneSchema.parse({
		schemaVersion: 1,
		width: options.width ?? 1080,
		height: options.height ?? 1350,
		background: { color: options.backgroundColor ?? '#F6F1E7' },
		layers: []
	});
}

export function createPhotoScene(fileId: string): StudioScene {
	const base = createDefaultScene();
	const size = Math.round(Math.min(base.width, base.height) * 0.8);
	return studioSceneSchema.parse({
		...base,
		layers: [
			{
				id: crypto.randomUUID(),
				type: 'image',
				x: Math.round((base.width - size) / 2),
				y: Math.round((base.height - size) / 2),
				width: size,
				height: size,
				rotation: 0,
				opacity: 1,
				locked: false,
				visible: true,
				fileId,
				fit: 'contain',
				cornerRadius: 16
			}
		]
	});
}

export function createStarterScene(
	templateKey: 'canvas-v1' | 'promo-feed' | 'promo-story',
	options: {
		width?: number;
		height?: number;
		backgroundColor?: string;
		title?: string;
	} = {}
): StudioScene {
	if (templateKey === 'canvas-v1') {
		return createDefaultScene(options);
	}
	const width = options.width ?? 1080;
	const height = options.height ?? (templateKey === 'promo-story' ? 1920 : 1350);
	const backgroundColor = options.backgroundColor ?? '#F6F1E7';
	const headerHeight = Math.round(height * 0.48);
	const titleY = headerHeight + 48;
	const subtitleY = titleY + Math.round(height * 0.12);
	const margin = 80;
	const innerWidth = Math.max(200, width - margin * 2);

	return studioSceneSchema.parse({
		schemaVersion: 1,
		width,
		height,
		background: { color: backgroundColor },
		layers: [
			{
				id: crypto.randomUUID(),
				name: 'Area media',
				type: 'shape',
				shape: 'rect',
				x: 0,
				y: 0,
				width,
				height: headerHeight,
				fill: '#B3261E',
				stroke: null,
				strokeWidth: 0,
				cornerRadius: 0
			},
			{
				id: crypto.randomUUID(),
				name: 'Judul',
				type: 'text',
				x: margin,
				y: titleY,
				width: innerWidth,
				height: 160,
				text: options.title?.trim() || 'Promo Spesial',
				fontFamily: 'Plus Jakarta Sans',
				fontSize: 72,
				fontWeight: 700,
				fill: '#1B1B1B',
				align: 'left',
				lineHeight: 1.15,
				letterSpacing: 0
			},
			{
				id: crypto.randomUUID(),
				name: 'Keterangan',
				type: 'text',
				x: margin,
				y: subtitleY,
				width: innerWidth,
				height: 120,
				text: STARTER_CAPTION_TEXT,
				fontFamily: 'Inter',
				fontSize: 36,
				fontWeight: 400,
				fill: '#4A4A4A',
				align: 'left',
				lineHeight: 1.25,
				letterSpacing: 0
			}
		]
	});
}

export function validateStudioScene(
	input: unknown
): { ok: true; scene: StudioScene } | { ok: false; error: string } {
	const parsed = studioSceneSchema.safeParse(input);
	if (!parsed.success) {
		return { ok: false, error: parsed.error.issues[0]?.message ?? 'Scene tidak valid' };
	}
	return { ok: true, scene: parsed.data };
}

export function applyStudioOps(
	currentScene: StudioScene,
	rawOps: unknown
): { ok: true; scene: StudioScene } | { ok: false; error: string } {
	const base = validateStudioScene(currentScene);
	if (!base.ok) return base;

	const opsParsed = studioOpsBatchSchema.safeParse(rawOps);
	if (!opsParsed.success) {
		return { ok: false, error: opsParsed.error.issues[0]?.message ?? 'Operasi tidak valid' };
	}

	let draft: StudioScene = structuredClone(base.scene);

	for (const op of opsParsed.data) {
		switch (op.op) {
			case 'replace_scene': {
				draft = structuredClone(op.scene);
				break;
			}
			case 'set_canvas': {
				if (op.width * op.height > STUDIO_LIMITS.maxTotalPixels) {
					return { ok: false, error: 'Total piksel kanvas melebihi batas' };
				}
				draft.width = op.width;
				draft.height = op.height;
				break;
			}
			case 'set_background': {
				draft.background.color = op.color;
				break;
			}
			case 'add_layer': {
				if (draft.layers.length >= STUDIO_LIMITS.maxLayers) {
					return { ok: false, error: 'Jumlah layer mencapai batas maksimal' };
				}
				if (draft.layers.some((layer) => layer.id === op.layer.id)) {
					return { ok: false, error: 'ID layer sudah dipakai' };
				}
				const idx =
					op.index === undefined ? draft.layers.length : Math.min(op.index, draft.layers.length);
				draft.layers.splice(idx, 0, structuredClone(op.layer));
				break;
			}
			case 'update_layer': {
				const idx = draft.layers.findIndex((layer) => layer.id === op.layerId);
				if (idx === -1) {
					return { ok: false, error: 'Layer tidak ditemukan' };
				}
				const nextCandidate: Record<string, unknown> = { ...draft.layers[idx] };
				for (const [key, value] of Object.entries(op.patch)) {
					if (
						value === null &&
						(key === 'productId' ||
							key === 'sides' ||
							key === 'label' ||
							key === 'labelFontFamily' ||
							key === 'labelFontSize' ||
							key === 'labelColor')
					) {
						delete nextCandidate[key];
					} else {
						nextCandidate[key] = value;
					}
				}
				const updatedLayer = studioLayerSchema.safeParse(nextCandidate);
				if (!updatedLayer.success) {
					return {
						ok: false,
						error: updatedLayer.error.issues[0]?.message ?? 'Perubahan layer tidak valid'
					};
				}
				draft.layers[idx] = updatedLayer.data;
				break;
			}
			case 'move_layer': {
				const target = draft.layers.find((layer) => layer.id === op.layerId);
				if (!target) {
					return { ok: false, error: 'Layer tidak ditemukan' };
				}
				target.x = op.x;
				target.y = op.y;
				if (op.width !== undefined) target.width = op.width;
				if (op.height !== undefined) target.height = op.height;
				if (op.rotation !== undefined) target.rotation = op.rotation;
				break;
			}
			case 'delete_layer': {
				const idx = draft.layers.findIndex((layer) => layer.id === op.layerId);
				if (idx === -1) {
					return { ok: false, error: 'Layer tidak ditemukan' };
				}
				draft.layers.splice(idx, 1);
				break;
			}
			case 'reorder_layer': {
				const fromIdx = draft.layers.findIndex((layer) => layer.id === op.layerId);
				if (fromIdx === -1) {
					return { ok: false, error: 'Layer tidak ditemukan' };
				}
				if (op.toIndex >= draft.layers.length) {
					return { ok: false, error: 'Urutan tujuan di luar batas layer' };
				}
				const [moved] = draft.layers.splice(fromIdx, 1);
				draft.layers.splice(op.toIndex, 0, moved);
				break;
			}
		}
	}

	return validateStudioScene(draft);
}

export function collectSceneFileIds(scene: StudioScene): string[] {
	const ids = new Set<string>();
	for (const layer of scene.layers) {
		if (layer.type === 'image') ids.add(layer.fileId);
	}
	return [...ids];
}

export const STARTER_CAPTION_TEXT = 'Tulis keterangan promo di sini';

const typedPricePattern = /\bRp\.?\s?\d/i;

export function layerPlainText(layer: StudioLayer): string {
	if (layer.type === 'text') return layer.text;
	if (layer.type === 'shape') return layer.label ?? '';
	return '';
}

export function hasTypedPrice(layer: StudioLayer): boolean {
	if (layer.type === 'text' && layer.productId) return false;
	return typedPricePattern.test(layerPlainText(layer));
}

export function collectSceneProductIds(scene: StudioScene): string[] {
	const ids = new Set<string>();
	for (const layer of scene.layers) {
		if (layer.type === 'text' && layer.productId) ids.add(layer.productId);
	}
	return [...ids];
}

export function validateSceneImageTotals(
	scene: StudioScene,
	filesById: ReadonlyMap<string, { sizeBytes: number; mime: string }>
): { ok: true } | { ok: false; error: string } {
	let totalBytes = 0;
	const allowedMimes = new Set(['image/png', 'image/jpeg', 'image/webp']);
	for (const fileId of collectSceneFileIds(scene)) {
		const meta = filesById.get(fileId);
		if (!meta) {
			return { ok: false, error: 'Berkas gambar tidak ditemukan pada workspace ini' };
		}
		if (!allowedMimes.has(meta.mime)) {
			return { ok: false, error: 'Format gambar harus PNG, JPEG, atau WebP' };
		}
		if (meta.sizeBytes <= 0 || meta.sizeBytes > STUDIO_LIMITS.maxImageBytes) {
			return { ok: false, error: 'Ukuran berkas gambar melebihi 2 MB' };
		}
		totalBytes += meta.sizeBytes;
		if (totalBytes > STUDIO_LIMITS.maxDesignImageBytes) {
			return { ok: false, error: 'Total ukuran gambar per desain melebihi 10 MB' };
		}
	}
	return { ok: true };
}
