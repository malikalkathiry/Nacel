import { createHash } from 'node:crypto';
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
import { convertLegacyPosterToScene } from '../../../studio/convert.js';
import { findTemplate, invalidSlotKeys, type SlotValues } from '../../../studio/templates.js';
import type { Database } from '../../db/context.js';
import { posterFiles, posters, products, socialPosts } from '../../db/schema.js';
import { config } from '../../config.js';
import { executeComposioTool } from '../../medsos/managed-oauth.js';
import { hasSecret } from '../../vault/index.js';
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
		return {
			entityType: 'poster',
			entityId: row.id,
			before: null,
			after: {
				title: row.title,
				version: row.version,
				status: row.status,
				width: scene.width,
				height: scene.height,
				layerCount: scene.layers.length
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
					version: revision.version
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
				version: nextVersion,
				status: params.autoRender ? 'antre' : 'draf',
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
	for (const key of ['image_url', 'url', 'download_url', 'output_url', 'image_base64', 'base64']) {
		const val = rec[key];
		if (typeof val === 'string' && val.length > 10) return val;
	}
	for (const val of Object.values(rec)) {
		const found = findImageOutput(val);
		if (found) return found;
	}
	return null;
}

async function saveImageToPosterFiles(
	db: Database,
	workspaceId: string,
	urlOrBase64: string,
	name: string
): Promise<string> {
	let bytes: Buffer;
	let mime = 'image/png';
	if (urlOrBase64.startsWith('http://') || urlOrBase64.startsWith('https://')) {
		const res = await fetch(urlOrBase64, { signal: AbortSignal.timeout(20_000) });
		if (!res.ok) throw new ActionError('Gagal mengunduh gambar hasil dari layanan desain.');
		const contentType = res.headers.get('content-type');
		if (contentType?.startsWith('image/')) mime = contentType.split(';')[0];
		bytes = Buffer.from(await res.arrayBuffer());
	} else {
		const clean = urlOrBase64.replace(/^data:image\/\w+;base64,/, '');
		bytes = Buffer.from(clean, 'base64');
	}
	if (bytes.byteLength === 0 || bytes.byteLength > STUDIO_LIMITS.maxDesignImageBytes) {
		throw new ActionError('Ukuran gambar hasil desain tidak valid.');
	}
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	const inserted = await db.execute<{ id: string }>(sql`
		INSERT INTO poster_files (workspace_id, kind, mime, name, size_bytes, sha256, bytes)
		VALUES (${workspaceId}::uuid, 'render', ${mime}, ${name}, ${bytes.byteLength}, ${sha256}, ${bytes})
		RETURNING id
	`);
	return inserted.rows[0].id;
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
		impacts: ['Menyimpan gambar hasil PhotoRoom ke berkas Studio untuk dipakai di poster.']
	}),
	execute: async (db, params, context) => {
		const apiKey = config.oauthEnv.COMPOSIO_API_KEY?.trim();
		if (!apiKey) throw new ActionError('COMPOSIO_API_KEY belum diatur di server.');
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
			args.image_file = `data:${file.mime};base64,${file.bytes.toString('base64')}`;
			if (params.mode === 'remove_bg') {
				slug = 'PHOTOROOM_REMOVE_BACKGROUND';
			} else {
				slug = 'PHOTOROOM_EDIT_IMAGE';
				if (params.prompt) args.prompt = params.prompt;
			}
		} else {
			if (!params.prompt) throw new ActionError('Isi deskripsi gambar (prompt) terlebih dahulu.');
			args.prompt = params.prompt;
		}
		const res = await executeComposioTool(apiKey, {
			slug,
			userId: context.workspaceId,
			arguments: args
		});
		if (!res.ok) throw new ActionError(res.error ?? 'PhotoRoom gagal memproses gambar.');
		const imageOut = findImageOutput(res.data);
		if (!imageOut) throw new ActionError('PhotoRoom tidak mengembalikan gambar.');
		const fileId = await saveImageToPosterFiles(
			db,
			context.workspaceId,
			imageOut,
			`photoroom-${params.mode}.png`
		);
		return {
			entityType: 'poster_file',
			entityId: fileId,
			before: null,
			after: { fileId, mode: params.mode }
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
			height: z.number().int().min(400).max(2500).default(1350),
			templateId: optionalText(120)
		})
		.strict(),
	describe: (params) => ({
		summary: `Buat poster Canva "${params.title}" (${params.width}x${params.height})`,
		impacts: ['Membuat desain di akun Canva terhubung dan menyimpan pratinjau PNG ke Studio.']
	}),
	execute: async (db, params, context) => {
		const apiKey = config.oauthEnv.COMPOSIO_API_KEY?.trim();
		if (!apiKey) throw new ActionError('COMPOSIO_API_KEY belum diatur di server.');
		const canvaConnected = await hasSecret(db, {
			workspaceId: context.workspaceId,
			kind: 'studio_canva_composio'
		});
		if (!canvaConnected) {
			throw new ActionError('Akun Canva belum terhubung. Hubungkan Canva di menu Koneksi.');
		}
		const createRes = await executeComposioTool(apiKey, {
			slug: 'CANVA_CREATE_DESIGN_MERGE_JOB',
			userId: context.workspaceId,
			arguments: {
				title: params.title,
				design_type: { type: 'custom', width: params.width, height: params.height }
			}
		});
		if (!createRes.ok) {
			throw new ActionError(createRes.error ?? 'Gagal membuat desain di Canva.');
		}
		const payload = (createRes.data.data as Record<string, unknown> | undefined) ?? createRes.data;
		const design = (payload.design as Record<string, unknown> | undefined) ?? payload;
		const designId = typeof design?.id === 'string' ? design.id : null;
		const urls = design?.urls as Record<string, unknown> | undefined;
		const editUrl = typeof urls?.edit_url === 'string' ? urls.edit_url : null;
		let renderFileId: string | null = null;
		if (designId) {
			const exportRes = await executeComposioTool(apiKey, {
				slug: 'CANVA_CREATE_DESIGN_EXPORT_JOB',
				userId: context.workspaceId,
				arguments: { design_id: designId, format: { type: 'png' } }
			});
			const exportPayload =
				(exportRes.data.data as Record<string, unknown> | undefined) ?? exportRes.data;
			const job = exportPayload.job as Record<string, unknown> | undefined;
			const jobId = typeof job?.id === 'string' ? job.id : null;
			if (jobId) {
				for (let attempt = 0; attempt < 5; attempt++) {
					await new Promise((r) => setTimeout(r, 1500));
					const poll = await executeComposioTool(apiKey, {
						slug: 'CANVA_GET_DESIGN_EXPORT_JOB_RESULT',
						userId: context.workspaceId,
						arguments: { export_id: jobId }
					});
					const imgUrl = findImageOutput(poll.data);
					if (imgUrl) {
						renderFileId = await saveImageToPosterFiles(
							db,
							context.workspaceId,
							imgUrl,
							`${params.title}.png`
						);
						break;
					}
				}
			}
		}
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
				renderFileId,
				status: renderFileId ? 'siap' : 'draf',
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
				canvaEditUrl: editUrl,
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
		const apiKey = config.oauthEnv.COMPOSIO_API_KEY?.trim();
		if (!apiKey) throw new ActionError('COMPOSIO_API_KEY belum diatur di server.');
		const figmaConnected = await hasSecret(db, {
			workspaceId: context.workspaceId,
			kind: 'studio_figma_composio'
		});
		if (!figmaConnected) {
			throw new ActionError('Akun Figma belum terhubung. Hubungkan Figma di menu Koneksi.');
		}
		const res = await executeComposioTool(apiKey, {
			slug: 'FIGMA_DOWNLOAD_FIGMA_IMAGES',
			userId: context.workspaceId,
			arguments: {
				file_key: params.fileKey,
				images: [{ node_id: params.nodeId, file_name: `${params.title}.png`, format: 'png' }]
			}
		});
		if (!res.ok) throw new ActionError(res.error ?? 'Gagal mengunduh gambar dari Figma.');
		const imgUrl = findImageOutput(res.data);
		if (!imgUrl) throw new ActionError('Figma tidak mengembalikan URL gambar.');
		const renderFileId = await saveImageToPosterFiles(
			db,
			context.workspaceId,
			imgUrl,
			`${params.title}.png`
		);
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

export const catalogStudioActions: ActionDefinition[] = [
	productCreate,
	productSetPrice,
	productArchive,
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
	studioFigmaImport
];
