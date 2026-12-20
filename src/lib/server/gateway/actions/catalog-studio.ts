import { and, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	applyStudioOps,
	collectSceneFileIds,
	collectSceneProductIds,
	createStarterScene,
	hexColorSchema,
	STUDIO_LIMITS,
	studioOpsBatchSchema,
	validateSceneImageTotals,
	validateStudioScene,
	type StudioScene
} from '../../../studio/scene.js';
import { findTemplate, invalidSlotKeys, type SlotValues } from '../../../studio/templates.js';
import type { Database } from '../../db/context.js';
import { posterFiles, posters, products } from '../../db/schema.js';
import { ActionError, type ActionDefinition } from '../types.js';
import { define, optionalText, priceIdr, provenance, quantity, rupiah, text } from './shared.js';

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
			templateKey: z.enum(['canvas-v1', 'promo-feed', 'promo-story']).default('canvas-v1')
		})
		.strict()
		.refine((p) => p.width * p.height <= STUDIO_LIMITS.maxTotalPixels, {
			path: ['width'],
			message: `Total piksel melebihi ${STUDIO_LIMITS.maxTotalPixels}`
		}),
	describe: (params) => ({
		summary: `Buat desain kanvas Studio "${params.title}" (${params.width}x${params.height})`,
		impacts: ['Menyimpan draf desain kanvas baru di Studio. Tidak memposting ke medsos.']
	}),
	execute: async (db, params, context) => {
		const scene = createStarterScene(params.templateKey, {
			width: params.width,
			height: params.height,
			backgroundColor: params.backgroundColor,
			title: params.title
		});
		const [row] = await db
			.insert(posters)
			.values({
				workspaceId: context.workspaceId,
				title: params.title,
				templateKey: params.templateKey,
				slotValues: {},
				scene,
				status: 'siap',
				...provenance(context)
			})
			.returning({ id: posters.id, title: posters.title, version: posters.version });
		return {
			entityType: 'poster',
			entityId: row.id,
			before: null,
			after: {
				title: row.title,
				version: row.version,
				width: scene.width,
				height: scene.height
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
			title: text(120).optional()
		})
		.strict(),
	baseTargets: (params) => [{ table: 'posters', id: params.posterId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ title: posters.title, status: posters.status })
			.from(posters)
			.where(eq(posters.id, params.posterId));
		const isApproved = row?.status === 'disetujui';
		return {
			summary: isApproved
				? `Buat revisi desain "${row?.title ?? 'poster'}" (${params.ops.length} operasi)`
				: `Ubah desain "${row?.title ?? 'poster'}" (${params.ops.length} operasi)`,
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
		await validateSceneAssetsInDb(db, context.workspaceId, applied.scene);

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
					status: 'siap',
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
					status: 'siap',
					version: revision.version
				}
			};
		}

		const updated = await db
			.update(posters)
			.set({
				scene: applied.scene,
				...(params.title ? { title: params.title } : {}),
				status: 'siap',
				errorCode: null,
				approvedBy: null,
				approvedAt: null,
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
			before: { version: row.version, status: row.status },
			after: {
				version: updated[0].version,
				status: 'siap',
				layerCount: applied.scene.layers.length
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

export const catalogStudioActions: ActionDefinition[] = [
	productCreate,
	productSetPrice,
	posterCreateDraft,
	posterUpdateSlots,
	posterApprove,
	studioCreateDesign,
	studioApplyOps,
	studioRender
];
