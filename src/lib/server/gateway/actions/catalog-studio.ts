import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	applyStudioOps,
	collectSceneFileIds,
	collectSceneProductIds,
	createStarterScene,
	hasTypedPrice,
	hexColorSchema,
	layerPlainText,
	STARTER_CAPTION_TEXT,
	STUDIO_LIMITS,
	studioOpsBatchSchema,
	validateSceneImageTotals,
	validateStudioScene,
	type StudioScene
} from '../../../studio/scene.js';
import { convertLegacyPosterToScene } from '../../../studio/convert.js';
import {
	photoroomNoAccountMessage,
	photoroomNotConfiguredMessage
} from '../../../studio/photoroom.js';
import { checkSceneLayout } from '../../../studio/layout-check.js';
import {
	findTemplate,
	invalidSlotKeys,
	uploadLimits,
	type SlotValues
} from '../../../studio/templates.js';
import type { Database } from '../../db/context.js';
import { posterFiles, posters, products, socialPosts } from '../../db/schema.js';
import { config } from '../../config.js';
import { executeComposioTool, uploadComposioFile } from '../../medsos/managed-oauth.js';
import { fetchPublicBytes, PublicFetchError, sniffImageMime } from '../../net/public-fetch.js';
import { shrinkToUploadLimit } from '../../studio/shrink-image.js';
import { hasSecret } from '../../vault/index.js';
import { ActionError, type ActionContext, type ActionDefinition } from '../types.js';
import { define, optionalText, priceIdr, provenance, quantity, rupiah, text } from './shared.js';

async function skuHolder(db: Database, workspaceId: string, sku: string, exceptId?: string) {
	const [row] = await db
		.select({ name: products.name, sku: products.sku, archivedAt: products.archivedAt })
		.from(products)
		.where(
			and(
				eq(products.workspaceId, workspaceId),
				sql`lower(${products.sku}) = lower(${sku})`,
				exceptId ? ne(products.id, exceptId) : undefined
			)
		)
		.orderBy(sql`${products.archivedAt} NULLS FIRST`)
		.limit(1);
	return row;
}

const productCreate = define({
	type: 'product.create',
	risk: 'R1',
	schema: z
		.object({
			name: text(120),
			sku: optionalText(60),
			unit: text(20).default('pcs'),
			minStock: quantity.default('0'),
			reorderQty: quantity.default('0'),
			sellPriceIdr: priceIdr.optional()
		})
		.strict(),
	describe: (params) => ({
		summary: `Tambah produk "${params.name}"`,
		impacts: ['Membuat satu produk baru tanpa stok. Bisa diarsipkan lagi.']
	}),
	execute: async (db, params, context) => {
		const holder = params.sku && (await skuHolder(db, context.workspaceId, params.sku));
		if (holder) {
			throw new ActionError(
				holder.archivedAt
					? `SKU "${holder.sku}" masih terkunci oleh produk "${holder.name}" yang diarsipkan. Pulihkan produk itu di Stok › Diarsipkan, atau pakai SKU yang berbeda.`
					: `SKU "${holder.sku}" sudah dipakai produk "${holder.name}". Pakai SKU yang berbeda.`
			);
		}
		const [row] = await db
			.insert(products)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.returning({ id: products.id, name: products.name, version: products.version });
		return { entityType: 'product', entityId: row.id, before: null, after: row };
	}
});

const productSetPrice = define({
	type: 'product.set_price',
	risk: 'R1',
	schema: z.object({ productId: z.uuid(), sellPriceIdr: priceIdr }).strict(),
	baseTargets: (params) => [{ table: 'products', id: params.productId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: products.name })
			.from(products)
			.where(eq(products.id, params.productId));
		return {
			summary: `Atur harga jual ${row?.name ?? 'produk'}: ${rupiah(params.sellPriceIdr)}`,
			impacts: [
				'Poster yang sudah dirender dengan harga lama harus dirender ulang sebelum disetujui.'
			]
		};
	},
	execute: async (db, params, context) => {
		const [before] = await db
			.select({ sellPriceIdr: products.sellPriceIdr, version: products.version })
			.from(products)
			.where(
				and(
					eq(products.workspaceId, context.workspaceId),
					eq(products.id, params.productId),
					sql`${products.archivedAt} IS NULL`
				)
			);
		if (!before) throw new ActionError('Produk tidak ditemukan');
		await db
			.update(products)
			.set({
				sellPriceIdr: params.sellPriceIdr,
				version: sql`${products.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(and(eq(products.workspaceId, context.workspaceId), eq(products.id, params.productId)));
		return {
			entityType: 'product',
			entityId: params.productId,
			before: { sellPriceIdr: before.sellPriceIdr },
			after: { sellPriceIdr: params.sellPriceIdr }
		};
	}
});

const productArchive = define({
	type: 'product.archive',
	risk: 'R1',
	schema: z.object({ productId: z.uuid() }).strict(),
	baseTargets: (params) => [{ table: 'products', id: params.productId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: products.name })
			.from(products)
			.where(eq(products.id, params.productId));
		return {
			summary: `Arsipkan produk "${row?.name ?? 'produk'}"`,
			impacts: [
				'Produk disembunyikan dari daftar aktif dan tidak bisa dipilih di PO atau pesanan baru. Riwayat transaksi lama tetap tersimpan.'
			]
		};
	},
	execute: async (db, params, context) => {
		const [before] = await db
			.select({ id: products.id, archivedAt: products.archivedAt })
			.from(products)
			.where(
				and(
					eq(products.workspaceId, context.workspaceId),
					eq(products.id, params.productId),
					sql`${products.archivedAt} IS NULL`
				)
			);
		if (!before) throw new ActionError('Produk tidak ditemukan atau sudah diarsipkan');
		await db
			.update(products)
			.set({
				archivedAt: sql`now()`,
				version: sql`${products.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(and(eq(products.workspaceId, context.workspaceId), eq(products.id, params.productId)));
		return {
			entityType: 'product',
			entityId: params.productId,
			before: { archivedAt: null },
			after: { archivedAt: 'now' }
		};
	}
});

const productRestore = define({
	type: 'product.restore',
	risk: 'R1',
	schema: z.object({ productId: z.uuid() }).strict(),
	baseTargets: (params) => [{ table: 'products', id: params.productId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: products.name })
			.from(products)
			.where(eq(products.id, params.productId));
		return {
			summary: `Pulihkan produk "${row?.name ?? 'produk'}" dari arsip`,
			impacts: ['Produk muncul lagi di daftar aktif dan bisa dipilih di PO dan pesanan baru.']
		};
	},
	execute: async (db, params, context) => {
		const [before] = await db
			.select({ sku: products.sku, archivedAt: products.archivedAt })
			.from(products)
			.where(and(eq(products.workspaceId, context.workspaceId), eq(products.id, params.productId)))
			.for('update');
		if (!before?.archivedAt) throw new ActionError('Produk diarsipkan tidak ditemukan');
		const holder =
			before.sku && (await skuHolder(db, context.workspaceId, before.sku, params.productId));
		if (holder && !holder.archivedAt) {
			throw new ActionError(
				`SKU "${before.sku}" sekarang dipakai produk aktif "${holder.name}", jadi produk ini belum bisa dipulihkan. Arsipkan produk itu dulu bila memang duplikat.`
			);
		}
		await db
			.update(products)
			.set({
				archivedAt: null,
				version: sql`${products.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(and(eq(products.workspaceId, context.workspaceId), eq(products.id, params.productId)));
		return {
			entityType: 'product',
			entityId: params.productId,
			before: { archived: true },
			after: { archived: false }
		};
	}
});

const catalogArchiveProducts = define({
	type: 'catalog.archive_products',
	risk: 'R1',
	schema: z
		.object({
			productIds: z.array(z.uuid()).min(1).max(100)
		})
		.strict(),
	baseTargets: (params) =>
		[...new Set(params.productIds)].map((id) => ({ table: 'products' as const, id })),
	describe: async (params, db) => {
		const ids = [...new Set(params.productIds)];
		const rows = await db
			.select({ name: products.name })
			.from(products)
			.where(inArray(products.id, ids));
		const preview = rows
			.slice(0, 5)
			.map((r) => r.name)
			.join(', ');
		return {
			summary: `Arsipkan ${ids.length} produk`,
			impacts: [
				preview
					? `Produk (${rows.length}): ${preview}${rows.length > 5 ? ', …' : ''}.`
					: 'Produk disembunyikan dari daftar aktif; riwayat transaksi lama tetap aman.'
			]
		};
	},
	execute: async (db, params, context) => {
		const ids = [...new Set(params.productIds)];
		const active = await db
			.select({ id: products.id })
			.from(products)
			.where(
				and(
					eq(products.workspaceId, context.workspaceId),
					inArray(products.id, ids),
					sql`${products.archivedAt} IS NULL`
				)
			);
		if (active.length === 0) {
			throw new ActionError('Tidak ada produk aktif yang ditemukan untuk diarsipkan.');
		}
		const activeIds = active.map((r) => r.id);
		await db
			.update(products)
			.set({
				archivedAt: sql`now()`,
				version: sql`${products.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(and(eq(products.workspaceId, context.workspaceId), inArray(products.id, activeIds)));
		return {
			entityType: 'product',
			entityId: activeIds[0],
			before: { archivedCount: 0 },
			after: { archivedCount: activeIds.length }
		};
	}
});

const slotValues = z.record(z.string(), z.unknown());

function slotSchema<Shape extends { templateKey: string; slotValues: Record<string, unknown> }>(
	value: z.ZodType<Shape>
) {
	return value.superRefine((params, context) => {
		const template = findTemplate(params.templateKey);
		if (!template) {
			context.addIssue({
				code: 'custom',
				path: ['templateKey'],
				message: 'Template tidak dikenal'
			});
			return;
		}
		for (const key of invalidSlotKeys(template, params.slotValues)) {
			context.addIssue({ code: 'custom', path: [key], message: 'Isian tidak valid' });
		}
	});
}

async function requireSlotReferences(db: Database, workspaceId: string, values: SlotValues) {
	const entries = Object.values(values);
	const productIds = entries.flatMap((v) =>
		typeof v === 'object' && 'productId' in v ? [v.productId] : []
	);
	const fileIds = entries.flatMap((v) =>
		typeof v === 'object' && 'fileId' in v ? [v.fileId] : []
	);
	if (productIds.length > 0) {
		const found = await db
			.select({ id: products.id, sellPriceIdr: products.sellPriceIdr })
			.from(products)
			.where(
				and(
					eq(products.workspaceId, workspaceId),
					inArray(products.id, productIds),
					sql`${products.archivedAt} IS NULL`
				)
			);
		if (found.length !== new Set(productIds).size) throw new ActionError('Produk tidak ditemukan');
		if (found.some((row) => row.sellPriceIdr === null))
			throw new ActionError('Harga jual produk belum diisi. Isi dulu di menu Stok.');
	}
	if (fileIds.length > 0) {
		const found = await db
			.select({ id: posterFiles.id })
			.from(posterFiles)
			.where(
				and(
					eq(posterFiles.workspaceId, workspaceId),
					eq(posterFiles.kind, 'upload'),
					inArray(posterFiles.id, fileIds)
				)
			);
		if (found.length !== new Set(fileIds).size) throw new ActionError('Foto tidak ditemukan');
	}
}

function requireAgentPricesFromProducts(
	context: ActionContext,
	before: StudioScene | null,
	after: StudioScene
) {
	if (context.actor.type !== 'agent') return;
	const previous = new Map(
		(before?.layers ?? []).map((layer) => [layer.id, layerPlainText(layer)])
	);
	const typed = after.layers.some(
		(layer) => hasTypedPrice(layer) && previous.get(layer.id) !== layerPlainText(layer)
	);
	if (typed) {
		throw new ActionError(
			'Harga di poster harus diambil dari produk. Sebut produknya, atau hapus angka harganya.'
		);
	}
}

async function validateSceneAssetsInDb(db: Database, workspaceId: string, scene: StudioScene) {
	const fileIds = collectSceneFileIds(scene);
	if (fileIds.length > 0) {
		const rows = await db
			.select({ id: posterFiles.id, sizeBytes: posterFiles.sizeBytes, mime: posterFiles.mime })
			.from(posterFiles)
			.where(
				and(
					eq(posterFiles.workspaceId, workspaceId),
					eq(posterFiles.kind, 'upload'),
					inArray(posterFiles.id, fileIds)
				)
			);
		const byId = new Map(rows.map((r) => [r.id, { sizeBytes: r.sizeBytes, mime: r.mime }]));
		const check = validateSceneImageTotals(scene, byId);
		if (!check.ok) throw new ActionError(check.error);
	}
	const productIds = collectSceneProductIds(scene);
	if (productIds.length > 0) {
		const rows = await db
			.select({ id: products.id, sellPriceIdr: products.sellPriceIdr })
			.from(products)
			.where(
				and(
					eq(products.workspaceId, workspaceId),
					inArray(products.id, productIds),
					sql`${products.archivedAt} IS NULL`
				)
			);
		if (rows.length !== productIds.length) throw new ActionError('Produk tidak ditemukan');
		if (rows.some((row) => row.sellPriceIdr === null)) {
			throw new ActionError('Harga jual produk belum diisi. Isi dulu di menu Stok.');
		}
	}
}

const posterCreateDraft = define({
	type: 'poster.create_draft',
	risk: 'R1',
	schema: slotSchema(z.object({ title: text(120), templateKey: text(60), slotValues }).strict()),
	describe: (params) => ({
		summary: `Buat poster "${params.title}"`,
		impacts: ['Membuat draf poster dan merendernya. Belum diposting ke mana pun.']
	}),
	execute: async (db, params, context) => {
		await requireSlotReferences(db, context.workspaceId, params.slotValues as SlotValues);
		const [row] = await db
			.insert(posters)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.returning({ id: posters.id, title: posters.title, version: posters.version });
		return { entityType: 'poster', entityId: row.id, before: null, after: row };
	}
});

const posterUpdateSlots = define({
	type: 'poster.update_slots',
	risk: 'R1',
	schema: slotSchema(
		z
			.object({
				posterId: z.uuid(),
				version: z.number().int().min(1),
				title: text(120),
				templateKey: text(60),
				slotValues
			})
			.strict()
	),
	baseTargets: (params) => [{ table: 'posters', id: params.posterId }],
	describe: (params) => ({
		summary: `Ubah isi poster "${params.title}"`,
		impacts: ['Poster dirender ulang. Persetujuan sebelumnya hilang.']
	}),
	execute: async (db, params, context) => {
		const [before] = await db
			.select({
				status: posters.status,
				version: posters.version,
				templateKey: posters.templateKey
			})
			.from(posters)
			.where(and(eq(posters.workspaceId, context.workspaceId), eq(posters.id, params.posterId)))
			.for('update');
		if (!before) throw new ActionError('Poster tidak ditemukan');
		if (before.version !== params.version)
			throw new ActionError('Poster sudah berubah. Muat ulang lalu coba lagi.');
		if (before.templateKey !== params.templateKey) throw new ActionError('Template tidak cocok');
		await requireSlotReferences(db, context.workspaceId, params.slotValues as SlotValues);
		await db
			.update(posters)
			.set({
				title: params.title,
				slotValues: params.slotValues,
				status: 'antre',
				errorCode: null,
				approvedBy: null,
				approvedAt: null,
				version: sql`${posters.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(and(eq(posters.workspaceId, context.workspaceId), eq(posters.id, params.posterId)));
		return {
			entityType: 'poster',
			entityId: params.posterId,
			before: { status: before.status, version: before.version },
			after: { status: 'antre', version: before.version + 1 }
		};
	}
});

const posterApprove = define({
	type: 'poster.approve',
	risk: 'R2',
	schema: z.object({ posterId: z.uuid(), version: z.number().int().min(1) }).strict(),
	baseTargets: (params) => [{ table: 'posters', id: params.posterId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ title: posters.title })
			.from(posters)
			.where(eq(posters.id, params.posterId));
		return {
			summary: `Setujui poster "${row?.title ?? ''}"`,
			impacts: [
				'Poster ditandai siap dipakai. Harga di gambar dicek ulang ke harga jual produk.',
				'Tidak memposting ke medsos; itu aksi terpisah.'
			]
		};
	},
	execute: async (db, params, context) => {
		const [row] = await db
			.select()
			.from(posters)
			.where(and(eq(posters.workspaceId, context.workspaceId), eq(posters.id, params.posterId)))
			.for('update');
		if (!row) throw new ActionError('Poster tidak ditemukan');
		if (row.version !== params.version)
			throw new ActionError('Poster sudah berubah. Muat ulang lalu coba lagi.');
		if (row.status !== 'siap')
			throw new ActionError('Hanya poster berstatus siap yang bisa disetujui');
		const rendered = row.renderedPrices ?? {};
		if (row.scene) {
			if (!row.renderFileId) {
				throw new ActionError('Poster belum dirender. Jalankan render terlebih dahulu.');
			}
			const sceneCheck = validateStudioScene(row.scene);
			if (!sceneCheck.ok) throw new ActionError(sceneCheck.error);
			if (
				sceneCheck.scene.layers.some(
					(layer) => layerPlainText(layer).trim() === STARTER_CAPTION_TEXT
				)
			) {
				throw new ActionError(
					`Masih ada teks contoh "${STARTER_CAPTION_TEXT}". Ganti dulu, lalu render ulang.`
				);
			}
			const sceneProductIds = collectSceneProductIds(sceneCheck.scene);
			const current =
				sceneProductIds.length > 0
					? await db
							.select({ id: products.id, sellPriceIdr: products.sellPriceIdr })
							.from(products)
							.where(
								and(
									eq(products.workspaceId, context.workspaceId),
									inArray(products.id, sceneProductIds)
								)
							)
					: [];
			const priceOf = new Map(current.map((product) => [product.id, product.sellPriceIdr]));
			for (const layer of sceneCheck.scene.layers) {
				if (layer.type !== 'text' || !layer.productId) continue;
				if (priceOf.get(layer.productId) !== rendered[layer.id]) {
					throw new ActionError(
						'Harga jual berubah sejak poster dirender. Render ulang sebelum menyetujui.'
					);
				}
			}
		} else {
			const slotEntries = Object.entries(row.slotValues as SlotValues);
			const productIds = slotEntries.flatMap(([, v]) =>
				typeof v === 'object' && 'productId' in v ? [v.productId] : []
			);
			const current =
				productIds.length > 0
					? await db
							.select({ id: products.id, sellPriceIdr: products.sellPriceIdr })
							.from(products)
							.where(
								and(eq(products.workspaceId, context.workspaceId), inArray(products.id, productIds))
							)
					: [];
			const priceOf = new Map(current.map((product) => [product.id, product.sellPriceIdr]));
			for (const [key, value] of slotEntries) {
				if (typeof value !== 'object' || !('productId' in value)) continue;
				if (priceOf.get(value.productId) !== rendered[key])
					throw new ActionError(
						'Harga jual berubah sejak poster dirender. Ubah isi untuk render ulang.'
					);
			}
		}
		await db
			.update(posters)
			.set({
				status: 'disetujui',
				approvedBy: context.actor.type === 'user' ? context.actor.id : null,
				approvedAt: sql`now()`,
				version: sql`${posters.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(and(eq(posters.workspaceId, context.workspaceId), eq(posters.id, params.posterId)));
		return {
			entityType: 'poster',
			entityId: params.posterId,
			before: { status: 'siap', version: row.version },
			after: { status: 'disetujui', version: row.version + 1 }
		};
	}
});

const studioCreateDesign = define({
	type: 'studio.create_design',
	risk: 'R1',
	schema: z
		.object({
			title: text(120),
			width: z.number().int().min(STUDIO_LIMITS.minWidth).max(STUDIO_LIMITS.maxWidth).default(1080),
			height: z
				.number()
				.int()
				.min(STUDIO_LIMITS.minHeight)
				.max(STUDIO_LIMITS.maxHeight)
				.default(1350),
			backgroundColor: hexColorSchema.default('#F6F1E7'),
			templateKey: z.enum(['canvas-v1', 'promo-feed', 'promo-story']).default('canvas-v1'),
			ops: studioOpsBatchSchema.optional(),
			autoRender: z.boolean().optional()
		})
		.strict()
		.refine((p) => p.width * p.height <= STUDIO_LIMITS.maxTotalPixels, {
			path: ['width'],
			message: `Total piksel melebihi ${STUDIO_LIMITS.maxTotalPixels}`
		}),
	describe: (params) => ({
		summary: `Buat desain kanvas Studio "${params.title}" (${params.width}x${params.height})`,
		impacts: [
			params.autoRender
				? 'Menyimpan desain kanvas baru dan langsung mengantrekan render PNG. Tidak memposting ke medsos.'
				: 'Menyimpan draf desain kanvas baru di Studio. Tidak memposting ke medsos.'
		]
	}),
	execute: async (db, params, context) => {
		let scene = createStarterScene(params.templateKey, {
			width: params.width,
			height: params.height,
			backgroundColor: params.backgroundColor,
			title: params.title
		});
		if (params.ops && params.ops.length > 0) {
			const applied = applyStudioOps(scene, params.ops);
			if (!applied.ok) throw new ActionError(applied.error);
			scene = applied.scene;
		}
		requireAgentPricesFromProducts(context, null, scene);
		await validateSceneAssetsInDb(db, context.workspaceId, scene);
		const [row] = await db
			.insert(posters)
			.values({
				workspaceId: context.workspaceId,
				title: params.title,
				templateKey: params.templateKey,
				slotValues: {},
				scene,
				status: params.autoRender ? 'antre' : 'draf',
				...provenance(context)
			})
			.returning({
				id: posters.id,
				title: posters.title,
				version: posters.version,
				status: posters.status
			});
		const warnings = checkSceneLayout(scene);
		return {
			entityType: 'poster',
			entityId: row.id,
			before: null,
			after: {
				posterId: row.id,
				title: row.title,
				version: row.version,
				status: row.status,
				width: scene.width,
				height: scene.height,
				layerCount: scene.layers.length,
				...(warnings.length > 0 ? { warnings } : {})
			}
		};
	}
});

const studioApplyOps = define({
	type: 'studio.apply_ops',
	risk: 'R1',
	resolveRisk: async (params, db) => {
		const [row] = await db
			.select({ status: posters.status })
			.from(posters)
			.where(eq(posters.id, params.posterId));
		return row?.status === 'disetujui' ? 'R2' : 'R1';
	},
	schema: z
		.object({
			posterId: z.uuid(),
			expectedVersion: z.number().int().min(1),
			ops: studioOpsBatchSchema,
			title: text(120).optional(),
			autoRender: z.boolean().optional()
		})
		.strict(),
	baseTargets: (params) => [{ table: 'posters', id: params.posterId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ title: posters.title, status: posters.status })
			.from(posters)
			.where(eq(posters.id, params.posterId));
		const isApproved = row?.status === 'disetujui';
		const name = params.title ?? row?.title ?? 'poster';
		const isWholeSave = params.ops.length === 1 && params.ops[0].op === 'replace_scene';
		const change = isWholeSave ? '' : ` (${params.ops.length} perubahan)`;
		return {
			summary: isApproved
				? `Buat revisi desain "${name}"${change}`
				: isWholeSave
					? `Simpan desain "${name}"`
					: `Ubah desain "${name}"${change}`,
			impacts: isApproved
				? ['Membuat baris revisi draf baru dari poster yang sudah disetujui tanpa menimpa aslinya.']
				: ['Memperbarui scene kanvas secara atomik dan menaikkan versi desain.']
		};
	},
	execute: async (db, params, context) => {
		const [row] = await db
			.select()
			.from(posters)
			.where(and(eq(posters.workspaceId, context.workspaceId), eq(posters.id, params.posterId)))
			.for('update');
		if (!row) throw new ActionError('Poster tidak ditemukan');
		if (row.version !== params.expectedVersion) {
			throw new ActionError('Versi desain sudah berubah. Muat ulang versi terbaru.');
		}
		if (row.status === 'merender') {
			throw new ActionError('Poster sedang dirender. Tunggu sampai selesai sebelum menyunting.');
		}
		if (!row.scene) {
			throw new ActionError('Poster ini belum memakai format scene kanvas.');
		}

		const applied = applyStudioOps(row.scene, params.ops);
		if (!applied.ok) throw new ActionError(applied.error);
		requireAgentPricesFromProducts(context, row.scene, applied.scene);
		await validateSceneAssetsInDb(db, context.workspaceId, applied.scene);

		const warnings = checkSceneLayout(applied.scene);
		if (row.status === 'disetujui') {
			const nextTitle = params.title ?? row.title;
			const [revision] = await db
				.insert(posters)
				.values({
					workspaceId: context.workspaceId,
					title: nextTitle,
					templateKey: row.templateKey,
					slotValues: {},
					scene: applied.scene,
					status: 'draf',
					revisionOf: row.id,
					...provenance(context)
				})
				.returning({ id: posters.id, version: posters.version, title: posters.title });

			return {
				entityType: 'poster',
				entityId: revision.id,
				before: { sourcePosterId: row.id, status: 'disetujui', version: row.version },
				after: {
					posterId: revision.id,
					revisionOf: row.id,
					title: revision.title,
					status: 'draf',
					version: revision.version,
					...(warnings.length > 0 ? { warnings } : {})
				}
			};
		}

		const updated = await db.execute<{ version: number | null }>(
			sql`SELECT update_poster_scene_draft(${row.id}, ${params.expectedVersion}, ${JSON.stringify(applied.scene)}::jsonb, ${params.title ?? null}) AS version`
		);
		const nextVersion = updated.rows[0]?.version;

		if (nextVersion == null) {
			throw new ActionError('Konflik versi desain. Muat ulang versi terbaru.');
		}

		if (params.autoRender) {
			await db
				.update(posters)
				.set({ status: 'antre', errorCode: null, updatedAt: sql`now()` })
				.where(and(eq(posters.workspaceId, context.workspaceId), eq(posters.id, row.id)));
		}

		return {
			entityType: 'poster',
			entityId: row.id,
			before: { version: row.version, status: row.status },
			after: {
				posterId: row.id,
				version: nextVersion,
				status: params.autoRender ? 'antre' : 'draf',
				layerCount: applied.scene.layers.length,
				...(warnings.length > 0 ? { warnings } : {})
			}
		};
	}
});

const studioRender = define({
	type: 'studio.render',
	risk: 'R1',
	schema: z
		.object({
			posterId: z.uuid(),
			expectedVersion: z.number().int().min(1)
		})
		.strict(),
	baseTargets: (params) => [{ table: 'posters', id: params.posterId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ title: posters.title })
			.from(posters)
			.where(eq(posters.id, params.posterId));
		return {
			summary: `Antrekan render PNG untuk "${row?.title ?? 'poster'}"`,
			impacts: ['Memasukkan desain kanvas ke antrean render PNG di worker.']
		};
	},
	execute: async (db, params, context) => {
		const [row] = await db
			.select()
			.from(posters)
			.where(and(eq(posters.workspaceId, context.workspaceId), eq(posters.id, params.posterId)))
			.for('update');
		if (!row) throw new ActionError('Poster tidak ditemukan');
		if (row.version !== params.expectedVersion) {
			throw new ActionError('Versi desain sudah berubah. Muat ulang versi terbaru.');
		}
		if (row.status === 'merender') {
			throw new ActionError('Poster sedang dirender.');
		}
		if (!row.scene) {
			throw new ActionError('Poster ini belum memakai format scene kanvas.');
		}

		const checked = validateStudioScene(row.scene);
		if (!checked.ok) throw new ActionError(checked.error);
		await validateSceneAssetsInDb(db, context.workspaceId, checked.scene);

		const updated = await db
			.update(posters)
			.set({
				status: 'antre',
				errorCode: null,
				version: sql`${posters.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(posters.workspaceId, context.workspaceId),
					eq(posters.id, params.posterId),
					eq(posters.version, params.expectedVersion)
				)
			)
			.returning({ version: posters.version });

		if (updated.length !== 1) {
			throw new ActionError('Konflik versi desain. Muat ulang versi terbaru.');
		}

		return {
			entityType: 'poster',
			entityId: row.id,
			before: { status: row.status, version: row.version },
			after: { status: 'antre', version: updated[0].version }
		};
	}
});

const studioFromLegacy = define({
	type: 'studio.from_legacy',
	risk: 'R1',
	schema: z
		.object({
			posterId: z.uuid(),
			title: optionalText(120)
		})
		.strict(),
	baseTargets: (params) => [{ table: 'posters', id: params.posterId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ title: posters.title })
			.from(posters)
			.where(eq(posters.id, params.posterId));
		return {
			summary: `Salin poster template "${row?.title ?? 'poster'}" ke editor kanvas`,
			impacts: ['Membuat draf kanvas baru tanpa mengubah atau merusak poster template lama.']
		};
	},
	execute: async (db, params, context) => {
		const [row] = await db
			.select()
			.from(posters)
			.where(and(eq(posters.workspaceId, context.workspaceId), eq(posters.id, params.posterId)));
		if (!row) throw new ActionError('Poster tidak ditemukan');
		if (row.scene) {
			throw new ActionError('Poster ini sudah memakai format scene kanvas.');
		}
		if (typeof row.slotValues.source === 'string') {
			throw new ActionError(
				'Poster dari Canva, Figma, atau unggahan tidak bisa disalin ke editor kanvas.'
			);
		}
		const template = findTemplate(row.templateKey);
		if (!template) throw new ActionError('Template poster lama tidak dikenal.');

		const slotValues = row.slotValues as SlotValues;
		const hargaVal = slotValues.harga;
		const productId =
			hargaVal && typeof hargaVal === 'object' && 'productId' in hargaVal
				? hargaVal.productId
				: undefined;
		let priceIdr: number | null =
			typeof row.renderedPrices?.harga === 'number' ? row.renderedPrices.harga : null;
		let includeProductLink = false;
		if (productId) {
			const [prod] = await db
				.select({ sellPriceIdr: products.sellPriceIdr, archivedAt: products.archivedAt })
				.from(products)
				.where(and(eq(products.workspaceId, context.workspaceId), eq(products.id, productId)));
			if (prod && !prod.archivedAt && prod.sellPriceIdr !== null) {
				priceIdr = prod.sellPriceIdr;
				includeProductLink = true;
			}
		}

		const fotoVal = slotValues.foto;
		const fileId =
			fotoVal && typeof fotoVal === 'object' && 'fileId' in fotoVal ? fotoVal.fileId : undefined;
		let includeFile = false;
		if (fileId) {
			const [fileRow] = await db
				.select({ id: posterFiles.id })
				.from(posterFiles)
				.where(
					and(
						eq(posterFiles.workspaceId, context.workspaceId),
						eq(posterFiles.kind, 'upload'),
						eq(posterFiles.id, fileId)
					)
				);
			includeFile = Boolean(fileRow);
		}

		const candidate = convertLegacyPosterToScene(template, slotValues, {
			priceIdr,
			includeFile,
			includeProductLink
		});
		const checked = validateStudioScene(candidate);
		if (!checked.ok) throw new ActionError(checked.error);
		await validateSceneAssetsInDb(db, context.workspaceId, checked.scene);

		const copyTitle = params.title ?? `${row.title} (Kanvas)`.slice(0, 120);
		const [created] = await db
			.insert(posters)
			.values({
				workspaceId: context.workspaceId,
				title: copyTitle,
				templateKey: row.templateKey,
				slotValues: {},
				scene: checked.scene,
				status: 'draf',
				revisionOf: row.id,
				...provenance(context)
			})
			.returning({ id: posters.id, title: posters.title, version: posters.version });

		return {
			entityType: 'poster',
			entityId: created.id,
			before: null,
			after: {
				title: created.title,
				version: created.version,
				revisionOf: row.id,
				width: checked.scene.width,
				height: checked.scene.height
			}
		};
	}
});

const studioDeleteDesign = define({
	type: 'studio.delete_design',
	risk: 'R1',
	resolveRisk: async (params, db, actor) => {
		if (actor.type === 'agent') return 'R2';
		const [row] = await db
			.select({ status: posters.status })
			.from(posters)
			.where(eq(posters.id, params.posterId));
		if (row?.status === 'disetujui') return 'R2';
		const [scheduled] = await db
			.select({ id: socialPosts.id })
			.from(socialPosts)
			.where(and(eq(socialPosts.posterId, params.posterId), eq(socialPosts.status, 'terjadwal')))
			.limit(1);
		return scheduled ? 'R2' : 'R1';
	},
	schema: z
		.object({
			posterId: z.uuid(),
			expectedVersion: z.number().int().min(1)
		})
		.strict(),
	baseTargets: (params) => [{ table: 'posters', id: params.posterId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ title: posters.title, status: posters.status })
			.from(posters)
			.where(eq(posters.id, params.posterId));
		const linkedPosts = await db
			.select({ status: socialPosts.status })
			.from(socialPosts)
			.where(eq(socialPosts.posterId, params.posterId));
		const impacts = ['Menghapus desain poster dan berkas hasil render terkait secara permanen.'];
		if (row?.status === 'disetujui') {
			impacts.push('Poster ini berstatus disetujui dan tidak dapat dipulihkan setelah dihapus.');
		}
		if (linkedPosts.length > 0) {
			const scheduledCount = linkedPosts.filter((post) => post.status === 'terjadwal').length;
			impacts.push(
				scheduledCount > 0
					? `Melepas tautan poster dari ${linkedPosts.length} posting Medsos (${scheduledCount} terjadwal).`
					: `Melepas tautan poster dari ${linkedPosts.length} posting Medsos.`
			);
		}
		return {
			summary: `Hapus desain "${row?.title ?? 'poster'}"`,
			impacts
		};
	},
	execute: async (db, params) => {
		const [row] = await db
			.select({
				id: posters.id,
				title: posters.title,
				status: posters.status,
				version: posters.version,
				renderFileId: posters.renderFileId
			})
			.from(posters)
			.where(eq(posters.id, params.posterId));
		if (!row) throw new ActionError('Poster tidak ditemukan.');
		if (row.version !== params.expectedVersion) {
			throw new ActionError('Konflik versi desain. Muat ulang daftar poster.');
		}
		if (row.status === 'merender') {
			throw new ActionError('Poster sedang dirender oleh worker. Tunggu sampai selesai.');
		}

		try {
			const res = await db.execute<{
				id: string;
				title: string;
				status: string;
				version: number;
				deleted_files: number;
			}>(sql`SELECT * FROM delete_poster_design(${params.posterId}, ${params.expectedVersion})`);
			const deleted = res.rows[0];
			if (!deleted) {
				throw new ActionError('Konflik versi desain. Muat ulang daftar poster.');
			}
			return {
				entityType: 'poster',
				entityId: deleted.id,
				before: {
					title: row.title,
					status: row.status,
					version: row.version,
					renderFileId: row.renderFileId
				},
				after: {
					deleted: true,
					title: deleted.title,
					deletedFiles: Number(deleted.deleted_files ?? 0)
				}
			};
		} catch (err) {
			if (
				typeof err === 'object' &&
				err !== null &&
				'code' in err &&
				(err as { code?: string }).code === 'NA304'
			) {
				throw new ActionError('Poster sedang dirender oleh worker. Tunggu sampai selesai.');
			}
			throw err;
		}
	}
});

function findImageOutput(obj: unknown): string | null {
	if (!obj || typeof obj !== 'object') return null;
	if (Array.isArray(obj)) {
		for (const item of obj) {
			const found = findImageOutput(item);
			if (found) return found;
		}
		return null;
	}
	const rec = obj as Record<string, unknown>;
	for (const key of [
		'image_url',
		'url',
		'download_url',
		'output_url',
		's3url',
		'image_base64',
		'base64'
	]) {
		const val = rec[key];
		if (typeof val === 'string' && val.length > 10) return val;
	}
	for (const val of Object.values(rec)) {
		const found = findImageOutput(val);
		if (found) return found;
	}
	return null;
}

type DesignService = 'PhotoRoom' | 'Canva' | 'Figma';
type FetchedImage = { bytes: Buffer; mime: string };

function composioApiKey(service: DesignService) {
	const apiKey = config.oauthEnv.COMPOSIO_API_KEY?.trim();
	if (!apiKey) {
		throw new ActionError(
			service === 'PhotoRoom'
				? photoroomNotConfiguredMessage
				: `${service} belum disiapkan di server Nacel. Hubungi pengelola Nacel.`
		);
	}
	return apiKey;
}

const canvaExportRefusals: Record<string, string> = {
	license_required:
		'Desain ini memakai elemen premium Canva yang belum dibeli, jadi Canva menolak mengekspornya. Ganti elemen itu atau beli lisensinya di Canva, lalu ambil gambar lagi.',
	approval_required:
		'Desain ini menunggu persetujuan di Canva sebelum bisa diekspor. Setujui dulu di Canva, lalu ambil gambar lagi.'
};

function serviceFailure(
	service: DesignService,
	slug: string,
	res: { status: number; error?: string }
): ActionError {
	console.error('composio', slug, res.status, res.error);
	if (service === 'Canva' && /license_required|required license/i.test(res.error ?? '')) {
		return new ActionError(canvaExportRefusals.license_required);
	}
	if (res.status === 401 || res.status === 403) {
		return new ActionError(
			service === 'PhotoRoom'
				? 'PhotoRoom menolak akses Nacel. Hubungi pengelola Nacel.'
				: `${service} menolak akses. Putuskan lalu sambungkan ulang ${service} di menu Koneksi.`
		);
	}
	if (res.status === 402 || res.status === 429) {
		return new ActionError(`Kuota ${service} sedang habis. Coba lagi nanti.`);
	}
	if (res.status === 404 && /no connected account/i.test(res.error ?? '')) {
		if (service === 'PhotoRoom') return new ActionError(photoroomNoAccountMessage);
		return new ActionError(
			`${service} belum punya akun tersambung di Composio. Pengelola Nacel perlu menyiapkannya dulu.`
		);
	}
	return new ActionError(
		service === 'PhotoRoom'
			? 'PhotoRoom sedang tidak bisa dipakai. Coba lagi nanti, atau unggah foto yang latarnya sudah bersih.'
			: `${service} sedang tidak bisa dipakai. Coba lagi nanti.`
	);
}

const renderMaxBytes = Math.min(STUDIO_LIMITS.maxDesignImageBytes, 8_388_608);
const tooLargeMessage = `Gambar hasil desain lebih dari ${renderMaxBytes / 1_048_576} MB, jadi tidak bisa disimpan. Kecilkan desainnya (kurangi foto resolusi besar) lalu ambil lagi.`;

async function fetchImage(urlOrBase64: string): Promise<FetchedImage> {
	let bytes: Buffer;
	if (urlOrBase64.startsWith('http://') || urlOrBase64.startsWith('https://')) {
		const fetched = await fetchPublicBytes(urlOrBase64, { maxBytes: renderMaxBytes }).catch(
			(error: unknown) => {
				console.error('unduh gambar', error instanceof Error ? error.message : error);
				throw new ActionError(
					error instanceof PublicFetchError && error.message === 'isi terlalu besar'
						? tooLargeMessage
						: 'Gagal mengunduh gambar hasil dari layanan desain.'
				);
			}
		);
		bytes = fetched.bytes;
	} else {
		bytes = Buffer.from(urlOrBase64.replace(/^data:image\/[\w+.-]+;base64,/, ''), 'base64');
	}
	if (bytes.byteLength > renderMaxBytes) throw new ActionError(tooLargeMessage);
	if (bytes.byteLength === 0) throw new ActionError('Gambar hasil desain kosong.');
	const mime = sniffImageMime(bytes);
	if (!mime) throw new ActionError('Hasil dari layanan desain bukan gambar PNG, JPEG, atau WebP.');
	return { bytes, mime };
}

async function saveRenderFile(db: Database, image: FetchedImage, name: string): Promise<string> {
	const inserted = await db.execute<{ id: string }>(
		sql`SELECT store_poster_render(${name}, ${image.mime}, ${image.bytes}) AS id`
	);
	return inserted.rows[0].id;
}

const uploadRefusals: Record<string, string> = {
	NA301:
		'Hasil PhotoRoom lebih dari 2 MB dan belum berhasil dikecilkan, jadi tidak bisa dipasang di poster. Coba foto sumber yang lebih kecil.',
	NA302: 'Hasil PhotoRoom bukan PNG, JPEG, atau WebP.',
	NA303: `Galeri foto Studio sudah penuh (${uploadLimits.maxFilesPerWorkspace} foto). Hapus foto yang tidak dipakai dulu.`
};

async function saveUploadFile(db: Database, image: FetchedImage, name: string): Promise<string> {
	try {
		const res = await db.execute<{ id: string }>(
			sql`SELECT store_poster_upload(${name}, ${image.mime}, ${image.bytes}, ${uploadLimits.maxFilesPerWorkspace}) AS id`
		);
		return res.rows[0].id;
	} catch (err) {
		const candidate = err as { code?: string; cause?: { code?: string } };
		const refusal = uploadRefusals[candidate.code ?? candidate.cause?.code ?? ''];
		if (refusal) throw new ActionError(refusal);
		throw err;
	}
}

const canvaPollAttempts = 20;
const canvaPollIntervalMs = 2000;

async function exportCanvaPng(
	db: Database,
	apiKey: string,
	workspaceId: string,
	designId: string,
	title: string
): Promise<string> {
	const slug = 'CANVA_POST_EXPORTS';
	const exportRes = await executeComposioTool(apiKey, {
		slug,
		version: 'latest',
		userId: workspaceId,
		arguments: { design_id: designId, format: { type: 'png' } }
	});
	if (!exportRes.ok) throw serviceFailure('Canva', slug, exportRes);
	const exportPayload =
		(exportRes.data.data as Record<string, unknown> | undefined) ?? exportRes.data;
	const job = exportPayload.job as Record<string, unknown> | undefined;
	const jobId = typeof job?.id === 'string' ? job.id : null;
	if (!jobId) {
		console.error(
			'composio',
			slug,
			'tanpa id ekspor',
			JSON.stringify(exportRes.data).slice(0, 400)
		);
		throw new ActionError('Canva tidak memberi nomor ekspor untuk desain ini. Coba ambil lagi.');
	}
	const pollSlug = 'CANVA_GET_DESIGN_EXPORT_JOB_RESULT';
	let lastPoll: unknown = null;
	for (let attempt = 0; attempt < canvaPollAttempts; attempt++) {
		await new Promise((r) => setTimeout(r, canvaPollIntervalMs));
		const poll = await executeComposioTool(apiKey, {
			slug: pollSlug,
			version: 'latest',
			userId: workspaceId,
			arguments: { exportId: jobId }
		});
		if (!poll.ok) throw serviceFailure('Canva', pollSlug, poll);
		lastPoll = poll.data;
		const pollPayload = (poll.data.data as Record<string, unknown> | undefined) ?? poll.data;
		const pollJob = (pollPayload.job as Record<string, unknown> | undefined) ?? pollPayload;
		if (pollJob.status === 'failed') {
			const code = (pollJob.error as { code?: string } | undefined)?.code ?? '';
			console.error('composio', pollSlug, 'ekspor gagal', JSON.stringify(pollJob.error ?? null));
			throw new ActionError(
				canvaExportRefusals[code] ?? 'Canva gagal mengekspor desainnya. Coba ambil gambarnya lagi.'
			);
		}
		const urls = pollJob.urls;
		const imgUrl =
			Array.isArray(urls) && typeof urls[0] === 'string' ? urls[0] : findImageOutput(poll.data);
		if (imgUrl) return saveRenderFile(db, await fetchImage(imgUrl), `${title}.png`);
	}
	console.error(
		'composio',
		pollSlug,
		'ekspor belum selesai',
		JSON.stringify(lastPoll)?.slice(0, 400)
	);
	throw new ActionError(
		`Canva belum selesai membuat gambarnya setelah ${(canvaPollAttempts * canvaPollIntervalMs) / 1000} detik. Coba ambil lagi sebentar lagi.`
	);
}

async function requireServiceConnected(
	db: Database,
	workspaceId: string,
	service: 'Canva' | 'Figma'
) {
	const connected = await hasSecret(db, {
		workspaceId,
		kind: service === 'Canva' ? 'studio_canva_composio' : 'studio_figma_composio'
	});
	if (!connected) {
		throw new ActionError(
			`Akun ${service} belum terhubung. Hubungkan ${service} di Koneksi (/koneksi#desain-studio).`
		);
	}
}

const studioPhotoroomProcess = define({
	type: 'studio.photoroom_process',
	risk: 'R1',
	schema: z
		.object({
			mode: z.enum(['remove_bg', 'generate', 'edit']),
			prompt: optionalText(500),
			fileId: z.uuid().optional()
		})
		.strict(),
	describe: (params) => ({
		summary:
			params.mode === 'remove_bg'
				? 'Hapus background foto produk (PhotoRoom)'
				: params.mode === 'generate'
					? `Generate foto produk AI (PhotoRoom): "${params.prompt ?? ''}"`
					: `Edit foto produk AI (PhotoRoom): "${params.prompt ?? ''}"`,
		impacts: [
			'Menyimpan gambar hasil PhotoRoom ke galeri Foto Studio agar bisa dipasang di poster.'
		]
	}),
	execute: async (db, params, context) => {
		const apiKey = composioApiKey('PhotoRoom');
		const args: Record<string, unknown> = {};
		let slug = 'PHOTOROOM_GENERATE_IMAGE';
		if (params.mode === 'remove_bg' || params.mode === 'edit') {
			if (!params.fileId) throw new ActionError('Pilih foto produk (fileId) terlebih dahulu.');
			const fileRes = await db.execute<{ bytes: Buffer; mime: string }>(sql`
				SELECT bytes, mime FROM poster_files
				WHERE workspace_id = ${context.workspaceId}::uuid AND id = ${params.fileId}::uuid
				LIMIT 1
			`);
			const file = fileRes.rows[0];
			if (!file) throw new ActionError('Berkas foto tidak ditemukan.');
			if (params.mode === 'remove_bg') {
				slug = 'PHOTOROOM_REMOVE_BACKGROUND';
			} else {
				slug = 'PHOTOROOM_EDIT_IMAGE';
				if (params.prompt) args.prompt = params.prompt;
			}
			args.image_file = await uploadComposioFile(apiKey, {
				toolkitSlug: 'photoroom',
				toolSlug: slug,
				filename: `foto.${file.mime === 'image/jpeg' ? 'jpg' : file.mime.split('/')[1]}`,
				mimetype: file.mime,
				bytes: file.bytes
			}).catch((error: unknown) => {
				console.error('composio upload', slug, error instanceof Error ? error.message : error);
				throw new ActionError('PhotoRoom belum bisa menerima foto. Coba lagi nanti.');
			});
		} else {
			if (!params.prompt) throw new ActionError('Isi deskripsi gambar (prompt) terlebih dahulu.');
			args.prompt = params.prompt;
		}
		const res = await executeComposioTool(apiKey, {
			slug,
			version: 'latest',
			userId: context.workspaceId,
			arguments: { ...args, environment: 'live' }
		});
		if (!res.ok) throw serviceFailure('PhotoRoom', slug, res);
		const imageOut = findImageOutput(res.data);
		if (!imageOut) throw new ActionError('PhotoRoom tidak mengembalikan gambar.');
		const fetched = await fetchImage(imageOut);
		const image = await shrinkToUploadLimit(fetched);
		const fileId = await saveUploadFile(db, image ?? fetched, `photoroom-${params.mode}`);
		return {
			entityType: 'poster_file',
			entityId: fileId,
			before: null,
			after: {
				fileId,
				mode: params.mode,
				...(image && image !== fetched ? { shrunkFromBytes: fetched.bytes.byteLength } : {})
			}
		};
	}
});

const studioCanvaCreate = define({
	type: 'studio.canva_create',
	risk: 'R1',
	schema: z
		.object({
			title: text(120),
			width: z.number().int().min(400).max(2500).default(1080),
			height: z.number().int().min(400).max(2500).default(1350)
		})
		.strict(),
	describe: (params) => ({
		summary: `Buat desain Canva kosong "${params.title}" (${params.width}x${params.height})`,
		impacts: [
			'Membuat desain kosong di akun Canva terhubung. Isinya diisi di Canva, lalu gambarnya diambil ke Studio.'
		]
	}),
	execute: async (db, params, context) => {
		const apiKey = composioApiKey('Canva');
		await requireServiceConnected(db, context.workspaceId, 'Canva');
		const slug = 'CANVA_POST_DESIGNS';
		const createRes = await executeComposioTool(apiKey, {
			slug,
			version: 'latest',
			userId: context.workspaceId,
			arguments: {
				title: params.title,
				design_type: { type: 'custom', width: params.width, height: params.height }
			}
		});
		if (!createRes.ok) throw serviceFailure('Canva', slug, createRes);
		const payload = (createRes.data.data as Record<string, unknown> | undefined) ?? createRes.data;
		const design = (payload.design as Record<string, unknown> | undefined) ?? payload;
		const designId = typeof design?.id === 'string' ? design.id : null;
		const urls = design?.urls as Record<string, unknown> | undefined;
		const editUrl = typeof urls?.edit_url === 'string' ? urls.edit_url : null;
		const [row] = await db
			.insert(posters)
			.values({
				workspaceId: context.workspaceId,
				title: params.title,
				templateKey: 'promo-feed',
				slotValues: {
					source: 'canva',
					...(designId ? { canvaDesignId: designId } : {}),
					...(editUrl ? { canvaEditUrl: editUrl } : {})
				},
				status: 'draf',
				...provenance(context)
			})
			.returning({ id: posters.id, title: posters.title, status: posters.status });
		return {
			entityType: 'poster',
			entityId: row.id,
			before: null,
			after: {
				posterId: row.id,
				title: row.title,
				status: row.status,
				canvaDesignId: designId,
				canvaEditUrl: editUrl
			}
		};
	}
});

const studioCanvaSync = define({
	type: 'studio.canva_sync',
	risk: 'R1',
	resolveRisk: async (params, db) => {
		const [row] = await db
			.select({ status: posters.status })
			.from(posters)
			.where(eq(posters.id, params.posterId));
		return row?.status === 'disetujui' ? 'R2' : 'R1';
	},
	schema: z.object({ posterId: z.uuid() }).strict(),
	baseTargets: (params) => [{ table: 'posters', id: params.posterId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ title: posters.title, status: posters.status })
			.from(posters)
			.where(eq(posters.id, params.posterId));
		return {
			summary: `Ambil gambar terbaru dari Canva untuk "${row?.title ?? 'poster'}"`,
			impacts: [
				row?.status === 'disetujui'
					? 'Gambar poster diganti hasil Canva terbaru, jadi poster perlu disetujui ulang.'
					: 'Gambar poster diganti hasil Canva terbaru.'
			]
		};
	},
	execute: async (db, params, context) => {
		const [row] = await db
			.select()
			.from(posters)
			.where(and(eq(posters.workspaceId, context.workspaceId), eq(posters.id, params.posterId)))
			.for('update');
		if (!row) throw new ActionError('Poster tidak ditemukan');
		const designId = row.slotValues.canvaDesignId;
		if (row.slotValues.source !== 'canva' || typeof designId !== 'string') {
			throw new ActionError('Poster ini tidak berasal dari Canva.');
		}
		const apiKey = composioApiKey('Canva');
		await requireServiceConnected(db, context.workspaceId, 'Canva');
		const renderFileId = await exportCanvaPng(db, apiKey, context.workspaceId, designId, row.title);
		await db.execute(sql`SELECT set_poster_render(${row.id}::uuid, ${renderFileId}::uuid)`);
		await db
			.update(posters)
			.set({
				status: 'siap',
				errorCode: null,
				approvedBy: null,
				approvedAt: null,
				version: sql`${posters.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(and(eq(posters.workspaceId, context.workspaceId), eq(posters.id, row.id)));
		return {
			entityType: 'poster',
			entityId: row.id,
			before: { status: row.status, version: row.version, renderFileId: row.renderFileId },
			after: { status: 'siap', version: row.version + 1, renderFileId }
		};
	}
});

function canvaDesignIdFrom(value: string): string | null {
	const trimmed = value.trim();
	if (/^D[A-Za-z0-9_-]{6,}$/.test(trimmed)) return trimmed;
	return trimmed.match(/\/design\/(D[A-Za-z0-9_-]{6,})/)?.[1] ?? null;
}

const studioCanvaImport = define({
	type: 'studio.canva_import',
	risk: 'R1',
	schema: z
		.object({
			title: text(120),
			designId: optionalText(300)
		})
		.strict(),
	describe: (params) => ({
		summary: `Ambil desain Canva "${params.title}" yang sudah ada ke Studio`,
		impacts: [
			'Mencari desain itu di akun Canva terhubung, mengambil gambar halaman pertamanya, dan menyimpannya sebagai poster Studio siap ditinjau. Desain di Canva tidak diubah dan tidak ada desain baru dibuat.'
		]
	}),
	execute: async (db, params, context) => {
		const apiKey = composioApiKey('Canva');
		await requireServiceConnected(db, context.workspaceId, 'Canva');
		let designId: string | null;
		let editUrl: string | null = null;
		let posterTitle = params.title;
		if (params.designId) {
			designId = canvaDesignIdFrom(params.designId);
			if (!designId) {
				throw new ActionError(
					'ID atau tautan desain Canva tidak dikenali. Tempel tautan desainnya (canva.com/design/D...).'
				);
			}
		} else {
			const slug = 'CANVA_LIST_USER_DESIGNS';
			const listRes = await executeComposioTool(apiKey, {
				slug,
				version: 'latest',
				userId: context.workspaceId,
				arguments: { query: params.title, ownership: 'any', limit: 25 }
			});
			if (!listRes.ok) throw serviceFailure('Canva', slug, listRes);
			const payload = (listRes.data.data as Record<string, unknown> | undefined) ?? listRes.data;
			const items = Array.isArray(payload.items)
				? (payload.items as Record<string, unknown>[])
				: [];
			if (!Array.isArray(payload.items)) {
				console.error(
					'composio',
					slug,
					'tanpa daftar desain',
					JSON.stringify(listRes.data).slice(0, 400)
				);
			}
			const wanted = params.title.toLowerCase();
			const matches = items.filter(
				(item) =>
					typeof item.id === 'string' &&
					typeof item.title === 'string' &&
					item.title.trim().toLowerCase() === wanted
			);
			if (matches.length === 0) {
				throw new ActionError(
					`Tidak ada desain Canva berjudul "${params.title}" di akun terhubung. Periksa judulnya, atau kirim tautan desainnya.`
				);
			}
			if (matches.length > 1) {
				throw new ActionError(
					`Ada ${matches.length} desain Canva berjudul "${params.title}". Kirim tautan desain yang dimaksud.`
				);
			}
			designId = matches[0].id as string;
			posterTitle = (matches[0].title as string).trim();
			const urls = matches[0].urls as Record<string, unknown> | undefined;
			editUrl = typeof urls?.edit_url === 'string' ? urls.edit_url : null;
		}
		const [existing] = await db
			.select({ id: posters.id })
			.from(posters)
			.where(
				and(
					eq(posters.workspaceId, context.workspaceId),
					sql`${posters.slotValues}->>'canvaDesignId' = ${designId}`
				)
			)
			.limit(1);
		if (existing) {
			throw new ActionError(
				'Desain Canva ini sudah ada di Studio. Buka posternya lalu tekan "Ambil ulang gambar dari Canva" (lewat agen: studio.canva_sync).'
			);
		}
		const renderFileId = await exportCanvaPng(
			db,
			apiKey,
			context.workspaceId,
			designId,
			posterTitle
		);
		const [row] = await db
			.insert(posters)
			.values({
				workspaceId: context.workspaceId,
				title: posterTitle,
				templateKey: 'promo-feed',
				slotValues: {
					source: 'canva',
					canvaDesignId: designId,
					...(editUrl ? { canvaEditUrl: editUrl } : {})
				},
				renderFileId,
				status: 'siap',
				...provenance(context)
			})
			.returning({ id: posters.id, title: posters.title, status: posters.status });
		return {
			entityType: 'poster',
			entityId: row.id,
			before: null,
			after: {
				posterId: row.id,
				title: row.title,
				status: row.status,
				canvaDesignId: designId,
				renderFileId
			}
		};
	}
});

const studioFigmaImport = define({
	type: 'studio.figma_import',
	risk: 'R1',
	schema: z
		.object({
			title: text(120),
			fileKey: text(120),
			nodeId: text(60)
		})
		.strict(),
	describe: (params) => ({
		summary: `Impor frame Figma "${params.title}"`,
		impacts: ['Mengunduh gambar PNG dari frame Figma terhubung dan menyimpannya ke Studio.']
	}),
	execute: async (db, params, context) => {
		const apiKey = composioApiKey('Figma');
		await requireServiceConnected(db, context.workspaceId, 'Figma');
		const slug = 'FIGMA_DOWNLOAD_FIGMA_IMAGES';
		const res = await executeComposioTool(apiKey, {
			slug,
			version: 'latest',
			userId: context.workspaceId,
			arguments: {
				file_key: params.fileKey,
				images: [{ node_id: params.nodeId, file_name: `${params.title}.png`, format: 'png' }]
			}
		});
		if (!res.ok) throw serviceFailure('Figma', slug, res);
		const imgUrl = findImageOutput(res.data);
		if (!imgUrl) throw new ActionError('Figma tidak mengembalikan gambar frame itu.');
		const renderFileId = await saveRenderFile(db, await fetchImage(imgUrl), `${params.title}.png`);
		const [row] = await db
			.insert(posters)
			.values({
				workspaceId: context.workspaceId,
				title: params.title,
				templateKey: 'promo-feed',
				slotValues: {
					source: 'figma',
					figmaFileKey: params.fileKey,
					figmaNodeId: params.nodeId
				},
				renderFileId,
				status: 'siap',
				...provenance(context)
			})
			.returning({ id: posters.id, title: posters.title, status: posters.status });
		return {
			entityType: 'poster',
			entityId: row.id,
			before: null,
			after: { posterId: row.id, title: row.title, status: row.status, renderFileId }
		};
	}
});

const studioUploadPoster = define({
	type: 'studio.upload_poster',
	risk: 'R1',
	schema: z.object({ title: text(120), fileId: z.uuid() }).strict(),
	describe: (params) => ({
		summary: `Unggah poster jadi "${params.title}"`,
		impacts: ['Gambar poster buatanmu sendiri disimpan ke Studio, siap disetujui.']
	}),
	execute: async (db, params, context) => {
		const fileRes = await db.execute<{ bytes: Buffer; mime: string; name: string }>(sql`
			SELECT bytes, mime, name FROM poster_files
			WHERE workspace_id = ${context.workspaceId}::uuid AND id = ${params.fileId}::uuid AND kind = 'upload'
			LIMIT 1
		`);
		const file = fileRes.rows[0];
		if (!file) throw new ActionError('Gambar poster tidak ditemukan. Unggah ulang gambarnya.');
		const renderFileId = await saveRenderFile(
			db,
			{ bytes: file.bytes, mime: file.mime },
			file.name
		);
		const [row] = await db
			.insert(posters)
			.values({
				workspaceId: context.workspaceId,
				title: params.title,
				templateKey: 'promo-feed',
				slotValues: { source: 'upload' },
				renderFileId,
				status: 'siap',
				...provenance(context)
			})
			.returning({ id: posters.id, title: posters.title, status: posters.status });
		return {
			entityType: 'poster',
			entityId: row.id,
			before: null,
			after: { posterId: row.id, title: row.title, status: row.status, renderFileId }
		};
	}
});

export const catalogStudioActions: ActionDefinition[] = [
	productCreate,
	productSetPrice,
	productArchive,
	productRestore,
	catalogArchiveProducts,
	posterCreateDraft,
	posterUpdateSlots,
	posterApprove,
	studioCreateDesign,
	studioApplyOps,
	studioRender,
	studioFromLegacy,
	studioDeleteDesign,
	studioPhotoroomProcess,
	studioCanvaCreate,
	studioCanvaSync,
	studioCanvaImport,
	studioFigmaImport,
	studioUploadPoster
];
