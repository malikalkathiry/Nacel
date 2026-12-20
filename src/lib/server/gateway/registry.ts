import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	contacts,
	deals,
	leads,
	organizations,
	posterFiles,
	posters,
	products,
	purchaseOrderLines,
	purchaseOrders,
	stockLocations,
	shiftAssignments,
	shiftTypes,
	staffMembers,
	stockMovements,
	supplierPrices,
	suppliers
} from '../db/schema.js';
import type { Database } from '../db/context.js';
import { dealStageLabels, dealStages } from '../../crm/deals.js';
import { leadStatusLabels, leadStatuses } from '../../crm/leads.js';
import {
	clock,
	clockPattern,
	isRealDate,
	datePattern,
	monthBounds,
	monthLabel,
	monthPattern,
	shiftDate,
	shiftsOverlap
} from '../../shift/times.js';
import { findTemplate, invalidSlotKeys, type SlotValues } from '../../studio/templates.js';
import { ActionError, type ActionContext, type ActionDefinition } from './types.js';

const rupiah = (value: number) => `Rp${new Intl.NumberFormat('id-ID').format(value)}`;

const text = (max: number) => z.string().trim().min(1).max(max);
const optionalText = (max: number) => z.string().trim().min(1).max(max).optional();
const quantity = z.string().regex(/^\d{1,11}(\.\d{1,3})?$/);
const priceIdr = z.number().int().min(0).max(1_000_000_000_000);
const signedQuantity = z
	.string()
	.regex(/^-?\d{1,11}(\.\d{1,3})?$/)
	.refine((value) => Number(value) !== 0);

function invalidFields(error: z.ZodError) {
	return [...new Set(error.issues.map((issue) => String(issue.path[0] ?? '')).filter(Boolean))];
}

function provenance(context: ActionContext) {
	return {
		createdByType: context.actor.type,
		createdById: context.actor.type === 'system' ? null : context.actor.id,
		createdByProposalId: context.proposalId
	};
}

function define<Params>(definition: {
	type: string;
	risk: 'R1' | 'R2';
	riskFor?: ActionDefinition<Params>['riskFor'];
	schema: z.ZodType<Params>;
	describe: ActionDefinition<Params>['describe'];
	baseTargets?: ActionDefinition<Params>['baseTargets'];
	execute: ActionDefinition<Params>['execute'];
}): ActionDefinition {
	const { schema, ...rest } = definition;
	return {
		...rest,
		parse: (input) => {
			const parsed = schema.safeParse(input);
			return parsed.success
				? { success: true, data: parsed.data }
				: { success: false, fields: invalidFields(parsed.error) };
		}
	} as ActionDefinition;
}

const organizationCreate = define({
	type: 'organization.create',
	risk: 'R1',
	schema: z
		.object({
			name: text(120),
			industry: optionalText(80),
			website: optionalText(200),
			notes: optionalText(1000)
		})
		.strict(),
	describe: (params) => ({
		summary: `Tambah organisasi "${params.name}"`,
		impacts: ['Membuat satu organisasi baru. Bisa diarsipkan lagi.']
	}),
	execute: async (db, params, context) => {
		const [row] = await db
			.insert(organizations)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.returning({
				id: organizations.id,
				name: organizations.name,
				version: organizations.version
			});
		return { entityType: 'organization', entityId: row.id, before: null, after: row };
	}
});

const contactCreate = define({
	type: 'contact.create',
	risk: 'R1',
	schema: z
		.object({
			name: text(120),
			businessName: optionalText(120),
			phoneE164: z
				.string()
				.regex(/^\+[1-9]\d{6,14}$/)
				.optional(),
			email: z.email().max(254).optional(),
			source: optionalText(80),
			notes: optionalText(1000),
			organizationId: z.uuid().optional()
		})
		.strict(),
	describe: (params) => ({
		summary: `Tambah kontak "${params.name}"`,
		impacts: ['Membuat satu kontak baru. Bisa diarsipkan lagi.']
	}),
	baseTargets: (params) =>
		params.organizationId ? [{ table: 'organizations', id: params.organizationId }] : [],
	execute: async (db, params, context) => {
		const [row] = await db
			.insert(contacts)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.returning({ id: contacts.id, name: contacts.name, version: contacts.version });
		return { entityType: 'contact', entityId: row.id, before: null, after: row };
	}
});

const nullableText = (max: number) => text(max).nullable().optional();

const organizationUpdate = define({
	type: 'organization.update',
	risk: 'R1',
	schema: z
		.object({
			organizationId: z.uuid(),
			version: z.number().int().min(1),
			name: text(120).optional(),
			industry: nullableText(80),
			website: nullableText(200),
			notes: nullableText(1000)
		})
		.strict(),
	baseTargets: (params) => [{ table: 'organizations', id: params.organizationId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: organizations.name })
			.from(organizations)
			.where(eq(organizations.id, params.organizationId));
		return {
			summary: `Ubah organisasi "${params.name ?? row?.name ?? ''}"`,
			impacts: ['Mengubah data satu organisasi. Nilai sebelumnya tercatat di Audit.']
		};
	},
	execute: async (db, params, context) => {
		const { organizationId, version, ...changes } = params;
		const [before] = await db
			.select({ version: organizations.version, archivedAt: organizations.archivedAt })
			.from(organizations)
			.where(
				and(
					eq(organizations.workspaceId, context.workspaceId),
					eq(organizations.id, organizationId)
				)
			)
			.for('update');
		if (!before || before.archivedAt) throw new ActionError('Organisasi tidak ditemukan');
		if (before.version !== version)
			throw new ActionError('Organisasi sudah berubah. Muat ulang lalu coba lagi.');
		const patch = Object.fromEntries(
			Object.entries(changes).filter(([, value]) => value !== undefined)
		);
		await db
			.update(organizations)
			.set({ ...patch, version: sql`${organizations.version} + 1`, updatedAt: sql`now()` })
			.where(
				and(
					eq(organizations.workspaceId, context.workspaceId),
					eq(organizations.id, organizationId)
				)
			);
		return {
			entityType: 'organization',
			entityId: organizationId,
			before: { version },
			after: { version: version + 1, changed: Object.keys(patch) }
		};
	}
});

const organizationArchive = define({
	type: 'organization.archive',
	risk: 'R1',
	schema: z.object({ organizationId: z.uuid(), version: z.number().int().min(1) }).strict(),
	baseTargets: (params) => [{ table: 'organizations', id: params.organizationId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: organizations.name })
			.from(organizations)
			.where(eq(organizations.id, params.organizationId));
		return {
			summary: `Arsipkan organisasi "${row?.name ?? ''}"`,
			impacts: ['Organisasi disembunyikan dari daftar. Kontaknya tetap ada.']
		};
	},
	execute: async (db, params, context) => {
		const [before] = await db
			.select({ version: organizations.version, archivedAt: organizations.archivedAt })
			.from(organizations)
			.where(
				and(
					eq(organizations.workspaceId, context.workspaceId),
					eq(organizations.id, params.organizationId)
				)
			)
			.for('update');
		if (!before || before.archivedAt) throw new ActionError('Organisasi tidak ditemukan');
		if (before.version !== params.version)
			throw new ActionError('Organisasi sudah berubah. Muat ulang lalu coba lagi.');
		await db
			.update(organizations)
			.set({
				archivedAt: sql`now()`,
				version: sql`${organizations.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(organizations.workspaceId, context.workspaceId),
					eq(organizations.id, params.organizationId)
				)
			);
		return {
			entityType: 'organization',
			entityId: params.organizationId,
			before: { version: before.version, archived: false },
			after: { version: before.version + 1, archived: true }
		};
	}
});

const contactUpdate = define({
	type: 'contact.update',
	risk: 'R1',
	schema: z
		.object({
			contactId: z.uuid(),
			version: z.number().int().min(1),
			name: text(120).optional(),
			businessName: nullableText(120),
			phoneE164: z
				.string()
				.regex(/^\+[1-9]\d{6,14}$/)
				.nullable()
				.optional(),
			email: z.email().max(254).nullable().optional(),
			source: nullableText(80),
			notes: nullableText(1000),
			organizationId: z.uuid().nullable().optional()
		})
		.strict(),
	baseTargets: (params) => [
		{ table: 'contacts', id: params.contactId },
		...(params.organizationId
			? [{ table: 'organizations' as const, id: params.organizationId }]
			: [])
	],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: contacts.name })
			.from(contacts)
			.where(eq(contacts.id, params.contactId));
		return {
			summary: `Ubah kontak "${params.name ?? row?.name ?? ''}"`,
			impacts: ['Mengubah data satu kontak. Nilai sebelumnya tercatat di Audit.']
		};
	},
	execute: async (db, params, context) => {
		const { contactId, version, ...changes } = params;
		const [before] = await db
			.select({ version: contacts.version, archivedAt: contacts.archivedAt })
			.from(contacts)
			.where(and(eq(contacts.workspaceId, context.workspaceId), eq(contacts.id, contactId)))
			.for('update');
		if (!before || before.archivedAt) throw new ActionError('Kontak tidak ditemukan');
		if (before.version !== version)
			throw new ActionError('Kontak sudah berubah. Muat ulang lalu coba lagi.');
		const patch = Object.fromEntries(
			Object.entries(changes).filter(([, value]) => value !== undefined)
		);
		await db
			.update(contacts)
			.set({ ...patch, version: sql`${contacts.version} + 1`, updatedAt: sql`now()` })
			.where(and(eq(contacts.workspaceId, context.workspaceId), eq(contacts.id, contactId)));
		return {
			entityType: 'contact',
			entityId: contactId,
			before: { version },
			after: { version: version + 1, changed: Object.keys(patch) }
		};
	}
});

const contactArchive = define({
	type: 'contact.archive',
	risk: 'R1',
	schema: z.object({ contactId: z.uuid(), version: z.number().int().min(1) }).strict(),
	baseTargets: (params) => [{ table: 'contacts', id: params.contactId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: contacts.name })
			.from(contacts)
			.where(eq(contacts.id, params.contactId));
		return {
			summary: `Arsipkan kontak "${row?.name ?? ''}"`,
			impacts: ['Kontak disembunyikan dari daftar. Datanya tetap tersimpan.']
		};
	},
	execute: async (db, params, context) => {
		const [before] = await db
			.select({ version: contacts.version, archivedAt: contacts.archivedAt })
			.from(contacts)
			.where(and(eq(contacts.workspaceId, context.workspaceId), eq(contacts.id, params.contactId)))
			.for('update');
		if (!before || before.archivedAt) throw new ActionError('Kontak tidak ditemukan');
		if (before.version !== params.version)
			throw new ActionError('Kontak sudah berubah. Muat ulang lalu coba lagi.');
		await db
			.update(contacts)
			.set({
				archivedAt: sql`now()`,
				version: sql`${contacts.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(and(eq(contacts.workspaceId, context.workspaceId), eq(contacts.id, params.contactId)));
		return {
			entityType: 'contact',
			entityId: params.contactId,
			before: { version: before.version, archived: false },
			after: { version: before.version + 1, archived: true }
		};
	}
});

const leadCreate = define({
	type: 'lead.create',
	risk: 'R1',
	schema: z
		.object({
			name: text(120),
			businessName: optionalText(120),
			phoneE164: z
				.string()
				.regex(/^\+[1-9]\d{6,14}$/)
				.optional(),
			email: z.email().max(254).optional(),
			source: optionalText(80),
			notes: optionalText(1000)
		})
		.strict(),
	describe: (params) => ({
		summary: `Tambah lead "${params.name}"`,
		impacts: ['Membuat satu lead baru berstatus Baru. Belum menjadi kontak.']
	}),
	execute: async (db, params, context) => {
		const [row] = await db
			.insert(leads)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.returning({ id: leads.id, name: leads.name, version: leads.version });
		return { entityType: 'lead', entityId: row.id, before: null, after: row };
	}
});

async function lockOpenLead(db: Database, workspaceId: string, leadId: string, version: number) {
	const [lead] = await db
		.select()
		.from(leads)
		.where(and(eq(leads.workspaceId, workspaceId), eq(leads.id, leadId)))
		.for('update');
	if (!lead) throw new ActionError('Lead tidak ditemukan');
	if (lead.convertedContactId) throw new ActionError('Lead sudah dikonversi menjadi kontak');
	if (lead.version !== version)
		throw new ActionError('Lead sudah berubah. Muat ulang lalu coba lagi.');
	return lead;
}

const leadSetStatus = define({
	type: 'lead.set_status',
	risk: 'R1',
	schema: z
		.object({
			leadId: z.uuid(),
			version: z.number().int().min(1),
			status: z.enum(leadStatuses)
		})
		.strict(),
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: leads.name })
			.from(leads)
			.where(eq(leads.id, params.leadId));
		return {
			summary: `Ubah status lead "${row?.name ?? ''}" menjadi ${leadStatusLabels[params.status]}`,
			impacts: ['Hanya mengubah status lead. Bisa diubah lagi.']
		};
	},
	execute: async (db, params, context) => {
		const lead = await lockOpenLead(db, context.workspaceId, params.leadId, params.version);
		await db
			.update(leads)
			.set({
				status: params.status,
				version: sql`${leads.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(and(eq(leads.workspaceId, context.workspaceId), eq(leads.id, params.leadId)));
		return {
			entityType: 'lead',
			entityId: params.leadId,
			before: { status: lead.status, version: lead.version },
			after: { status: params.status, version: lead.version + 1 }
		};
	}
});

const closeDate = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.refine((value) => !Number.isNaN(Date.parse(value)));

const dealFields = {
	valueIdr: z.number().int().min(0).max(1_000_000_000_000).optional(),
	expectedCloseDate: closeDate.optional()
};

const dealCreate = define({
	type: 'deal.create',
	risk: 'R1',
	schema: z
		.object({
			title: text(120),
			contactId: z.uuid().optional(),
			organizationId: z.uuid().optional(),
			...dealFields
		})
		.strict(),
	baseTargets: (params) => [
		...(params.contactId ? [{ table: 'contacts' as const, id: params.contactId }] : []),
		...(params.organizationId
			? [{ table: 'organizations' as const, id: params.organizationId }]
			: [])
	],
	describe: (params) => ({
		summary: `Tambah deal "${params.title}"${params.valueIdr === undefined ? '' : ` senilai ${rupiah(params.valueIdr)}`}`,
		impacts: ['Membuat satu deal baru di tahap Kualifikasi.']
	}),
	execute: async (db, params, context) => {
		const [row] = await db
			.insert(deals)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.returning({ id: deals.id, title: deals.title, version: deals.version });
		return { entityType: 'deal', entityId: row.id, before: null, after: row };
	}
});

const dealMoveStage = define({
	type: 'deal.move_stage',
	risk: 'R1',
	riskFor: (params) => (params.stage === 'menang' || params.stage === 'kalah' ? 'R2' : 'R1'),
	schema: z
		.object({
			dealId: z.uuid(),
			version: z.number().int().min(1),
			stage: z.enum(dealStages),
			lostReason: optionalText(300)
		})
		.strict()
		.superRefine((params, ctx) => {
			if (params.stage === 'kalah' && !params.lostReason)
				ctx.addIssue({ code: 'custom', path: ['lostReason'], message: 'Alasan wajib' });
			if (params.stage !== 'kalah' && params.lostReason)
				ctx.addIssue({ code: 'custom', path: ['lostReason'], message: 'Alasan hanya untuk kalah' });
		}),
	baseTargets: (params) => [{ table: 'deals', id: params.dealId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ title: deals.title })
			.from(deals)
			.where(eq(deals.id, params.dealId));
		return {
			summary: `Pindahkan deal "${row?.title ?? ''}" ke tahap ${dealStageLabels[params.stage]}`,
			impacts: ['Hanya mengubah tahap deal. Bisa dipindah lagi.']
		};
	},
	execute: async (db, params, context) => {
		const [before] = await db
			.select({ stage: deals.stage, version: deals.version })
			.from(deals)
			.where(and(eq(deals.workspaceId, context.workspaceId), eq(deals.id, params.dealId)))
			.for('update');
		if (!before) throw new ActionError('Deal tidak ditemukan');
		if (before.version !== params.version)
			throw new ActionError('Deal sudah berubah. Muat ulang lalu coba lagi.');
		if (before.stage === params.stage) throw new ActionError('Deal sudah berada di tahap itu');
		await db
			.update(deals)
			.set({
				stage: params.stage,
				lostReason: params.lostReason ?? null,
				version: sql`${deals.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(and(eq(deals.workspaceId, context.workspaceId), eq(deals.id, params.dealId)));
		return {
			entityType: 'deal',
			entityId: params.dealId,
			before: { stage: before.stage, version: before.version },
			after: { stage: params.stage, version: before.version + 1 }
		};
	}
});

const leadConvert = define({
	type: 'lead.convert',
	risk: 'R1',
	schema: z
		.object({
			leadId: z.uuid(),
			version: z.number().int().min(1),
			dealTitle: optionalText(120),
			...dealFields
		})
		.strict()
		.superRefine((params, ctx) => {
			const hasDealDetail = params.valueIdr !== undefined || params.expectedCloseDate;
			if (hasDealDetail && !params.dealTitle)
				ctx.addIssue({ code: 'custom', path: ['dealTitle'], message: 'Judul deal wajib' });
		}),
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: leads.name })
			.from(leads)
			.where(eq(leads.id, params.leadId));
		return {
			summary: `Jadikan lead "${row?.name ?? ''}" sebagai kontak${params.dealTitle ? ` dan deal "${params.dealTitle}"` : ''}`,
			impacts: [
				params.dealTitle
					? 'Membuat satu kontak dan satu deal dari data lead. Lead keluar dari daftar lead.'
					: 'Membuat satu kontak dari data lead. Lead keluar dari daftar lead.'
			]
		};
	},
	execute: async (db, params, context) => {
		const lead = await lockOpenLead(db, context.workspaceId, params.leadId, params.version);
		const [contact] = await db
			.insert(contacts)
			.values({
				workspaceId: context.workspaceId,
				name: lead.name,
				businessName: lead.businessName,
				phoneE164: lead.phoneE164,
				email: lead.email,
				source: lead.source,
				notes: lead.notes,
				...provenance(context)
			})
			.returning({ id: contacts.id });
		const [deal] = params.dealTitle
			? await db
					.insert(deals)
					.values({
						workspaceId: context.workspaceId,
						title: params.dealTitle,
						contactId: contact.id,
						valueIdr: params.valueIdr,
						expectedCloseDate: params.expectedCloseDate,
						...provenance(context)
					})
					.returning({ id: deals.id })
			: [];
		await db
			.update(leads)
			.set({
				convertedContactId: contact.id,
				convertedDealId: deal?.id ?? null,
				version: sql`${leads.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(and(eq(leads.workspaceId, context.workspaceId), eq(leads.id, params.leadId)));
		return {
			entityType: 'lead',
			entityId: params.leadId,
			before: { version: lead.version, convertedContactId: null },
			after: {
				version: lead.version + 1,
				convertedContactId: contact.id,
				convertedDealId: deal?.id ?? null
			}
		};
	}
});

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

async function requireLocation(db: Database, workspaceId: string, locationId?: string) {
	if (!locationId) return;
	const [location] = await db
		.select({ id: stockLocations.id })
		.from(stockLocations)
		.where(and(eq(stockLocations.workspaceId, workspaceId), eq(stockLocations.id, locationId)));
	if (!location) throw new ActionError('Lokasi stok tidak ditemukan');
}

async function orderTotal(db: Database, lines: { qty: string; unitPriceIdr: number }[]) {
	const result = await db.execute<{ total: string }>(sql`
		SELECT COALESCE(SUM(ROUND((line->>'qty')::numeric * (line->>'unitPriceIdr')::bigint)), 0)::text AS total
		FROM jsonb_array_elements(${JSON.stringify(lines)}::jsonb) AS line
	`);
	return Number(result.rows[0].total);
}

const supplierCreate = define({
	type: 'supplier.create',
	risk: 'R1',
	schema: z
		.object({
			name: text(120),
			phoneE164: z
				.string()
				.regex(/^\+[1-9]\d{6,14}$/)
				.optional(),
			email: z.email().max(254).optional(),
			address: optionalText(500),
			leadTimeDays: z.number().int().min(0).max(365).optional(),
			notes: optionalText(1000)
		})
		.strict(),
	describe: (params) => ({
		summary: `Tambah pemasok "${params.name}"`,
		impacts: ['Membuat satu pemasok baru. Tidak ada pesanan yang dibuat.']
	}),
	execute: async (db, params, context) => {
		const [row] = await db
			.insert(suppliers)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.returning({ id: suppliers.id, name: suppliers.name, version: suppliers.version });
		return { entityType: 'supplier', entityId: row.id, before: null, after: row };
	}
});

const supplierPriceSet = define({
	type: 'supplier_price.set',
	risk: 'R1',
	schema: z
		.object({
			supplierId: z.uuid(),
			productId: z.uuid(),
			unitPriceIdr: z.number().int().min(0).max(1_000_000_000_000),
			minQty: quantity.refine((value) => Number(value) > 0).default('1')
		})
		.strict(),
	describe: async (params, db) => {
		const [row] = await db
			.select({ supplier: suppliers.name, product: products.name })
			.from(suppliers)
			.innerJoin(products, eq(products.id, params.productId))
			.where(eq(suppliers.id, params.supplierId));
		return {
			summary: `Atur harga ${row?.product ?? 'produk'} dari ${row?.supplier ?? 'pemasok'}: ${rupiah(params.unitPriceIdr)}`,
			impacts: ['Menyimpan atau mengganti harga acuan. PO yang sudah ada tidak berubah.']
		};
	},
	execute: async (db, params, context) => {
		const [supplier] = await db
			.select({ id: suppliers.id })
			.from(suppliers)
			.where(
				and(
					eq(suppliers.workspaceId, context.workspaceId),
					eq(suppliers.id, params.supplierId),
					sql`${suppliers.archivedAt} IS NULL`
				)
			);
		const [product] = await db
			.select({ id: products.id })
			.from(products)
			.where(
				and(
					eq(products.workspaceId, context.workspaceId),
					eq(products.id, params.productId),
					sql`${products.archivedAt} IS NULL`
				)
			);
		if (!supplier || !product) throw new ActionError('Pemasok atau produk tidak ditemukan');
		const [row] = await db
			.insert(supplierPrices)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.onConflictDoUpdate({
				target: [supplierPrices.workspaceId, supplierPrices.supplierId, supplierPrices.productId],
				set: {
					unitPriceIdr: params.unitPriceIdr,
					minQty: params.minQty,
					updatedAt: sql`now()`
				}
			})
			.returning({ id: supplierPrices.id, unitPriceIdr: supplierPrices.unitPriceIdr });
		return { entityType: 'supplier_price', entityId: row.id, before: null, after: row };
	}
});

const purchaseLine = z
	.object({
		productId: z.uuid(),
		qty: quantity.refine((value) => Number(value) > 0),
		unitPriceIdr: z.number().int().min(0).max(1_000_000_000_000)
	})
	.strict();

const poCreateDraft = define({
	type: 'po.create_draft',
	risk: 'R1',
	schema: z
		.object({
			supplierId: z.uuid(),
			lines: z
				.array(purchaseLine)
				.min(1)
				.max(50)
				.refine((lines) => new Set(lines.map((line) => line.productId)).size === lines.length),
			expectedOn: z.iso.date().optional(),
			note: optionalText(500)
		})
		.strict(),
	describe: async (params, db) => {
		const [supplier] = await db
			.select({ name: suppliers.name })
			.from(suppliers)
			.where(eq(suppliers.id, params.supplierId));
		const total = await orderTotal(db, params.lines);
		return {
			summary: `Buat draf PO ke ${supplier?.name ?? 'pemasok'}: ${params.lines.length} barang, ${rupiah(total)}`,
			impacts: [
				'Membuat satu PO berstatus Draf. Stok tidak berubah dan tidak ada pesan terkirim.',
				'Draf bisa dipesan atau dibatalkan nanti.'
			]
		};
	},
	execute: async (db, params, context) => {
		const [supplier] = await db
			.select({ id: suppliers.id, archivedAt: suppliers.archivedAt })
			.from(suppliers)
			.where(
				and(eq(suppliers.workspaceId, context.workspaceId), eq(suppliers.id, params.supplierId))
			);
		if (!supplier || supplier.archivedAt)
			throw new ActionError('Pemasok tidak ditemukan atau sudah diarsipkan');
		const found = await db
			.select({ id: products.id })
			.from(products)
			.where(
				and(
					eq(products.workspaceId, context.workspaceId),
					inArray(
						products.id,
						params.lines.map((line) => line.productId)
					),
					sql`${products.archivedAt} IS NULL`
				)
			);
		if (found.length !== params.lines.length)
			throw new ActionError('Ada produk yang tidak ditemukan atau sudah diarsipkan');

		await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`po:${context.workspaceId}`}))`);
		const next = await db.execute<{ seq: number }>(sql`
			SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM purchase_orders WHERE workspace_id = ${context.workspaceId}
		`);
		const seq = Number(next.rows[0].seq);
		const total = await orderTotal(db, params.lines);
		const [order] = await db
			.insert(purchaseOrders)
			.values({
				workspaceId: context.workspaceId,
				seq,
				number: `PO-${String(seq).padStart(4, '0')}`,
				supplierId: params.supplierId,
				totalIdr: total,
				expectedOn: params.expectedOn ?? null,
				note: params.note ?? null,
				...provenance(context)
			})
			.returning({ id: purchaseOrders.id, number: purchaseOrders.number });
		await db.insert(purchaseOrderLines).values(
			params.lines.map((line) => ({
				workspaceId: context.workspaceId,
				poId: order.id,
				productId: line.productId,
				qty: line.qty,
				unitPriceIdr: line.unitPriceIdr
			}))
		);
		return {
			entityType: 'purchase_order',
			entityId: order.id,
			before: null,
			after: { number: order.number, totalIdr: total, lines: params.lines.length, status: 'draf' }
		};
	}
});

async function lockOrder(db: Database, workspaceId: string, poId: string, status: string) {
	const [order] = await db
		.select({
			id: purchaseOrders.id,
			number: purchaseOrders.number,
			status: purchaseOrders.status,
			totalIdr: purchaseOrders.totalIdr
		})
		.from(purchaseOrders)
		.where(and(eq(purchaseOrders.workspaceId, workspaceId), eq(purchaseOrders.id, poId)))
		.for('update');
	if (!order) throw new ActionError('PO tidak ditemukan');
	if (order.status !== status) throw new ActionError(`PO harus berstatus ${status}`);
	return order;
}

const poPlace = define({
	type: 'po.place',
	risk: 'R2',
	schema: z.object({ poId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [order] = await db
			.select({ number: purchaseOrders.number, total: purchaseOrders.totalIdr })
			.from(purchaseOrders)
			.where(eq(purchaseOrders.id, params.poId));
		return {
			summary: `Pesan ${order?.number ?? 'PO'}: ${rupiah(order?.total ?? 0)}`,
			impacts: [
				'Mengubah status PO dari Draf menjadi Dipesan.',
				'Stok belum berubah sampai barang diterima.',
				'Tidak ada pesan terkirim ke pemasok. Teks siap salin tersedia di halaman PO.'
			]
		};
	},
	baseTargets: (params) => [{ table: 'purchase_orders', id: params.poId }],
	execute: async (db, params, context) => {
		const order = await lockOrder(db, context.workspaceId, params.poId, 'draf');
		await db
			.update(purchaseOrders)
			.set({
				status: 'dipesan',
				version: sql`${purchaseOrders.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(purchaseOrders.workspaceId, context.workspaceId), eq(purchaseOrders.id, params.poId))
			);
		return {
			entityType: 'purchase_order',
			entityId: params.poId,
			before: { status: 'draf' },
			after: { status: 'dipesan', number: order.number }
		};
	}
});

const poReceive = define({
	type: 'po.receive',
	risk: 'R2',
	schema: z
		.object({
			poId: z.uuid(),
			lines: z
				.array(
					z
						.object({
							lineId: z.uuid(),
							qty: quantity.refine((value) => Number(value) > 0),
							locationId: z.uuid().optional(),
							batch: optionalText(60),
							expiresOn: z.iso.date().optional()
						})
						.strict()
				)
				.min(1)
				.max(50)
				.refine((lines) => new Set(lines.map((line) => line.lineId)).size === lines.length)
		})
		.strict(),
	describe: async (params, db) => {
		const [order] = await db
			.select({ number: purchaseOrders.number })
			.from(purchaseOrders)
			.where(eq(purchaseOrders.id, params.poId));
		return {
			summary: `Terima barang ${order?.number ?? 'PO'}: ${params.lines.length} baris`,
			impacts: [
				'Menambah stok sesuai jumlah yang diterima, tercatat di buku stok.',
				'PO selesai otomatis bila semua baris sudah diterima penuh.'
			]
		};
	},
	baseTargets: (params) => [{ table: 'purchase_orders', id: params.poId }],
	execute: async (db, params, context) => {
		const order = await lockOrder(db, context.workspaceId, params.poId, 'dipesan');
		const lines = await db
			.select()
			.from(purchaseOrderLines)
			.where(
				and(
					eq(purchaseOrderLines.workspaceId, context.workspaceId),
					eq(purchaseOrderLines.poId, params.poId)
				)
			)
			.for('update');
		const byId = new Map(lines.map((line) => [line.id, line]));
		const received = new Map<string, number>();

		for (const entry of params.lines) {
			const line = byId.get(entry.lineId);
			if (!line) throw new ActionError('Baris PO tidak ditemukan');
			const remaining = Number(line.qty) - Number(line.receivedQty);
			if (Number(entry.qty) > remaining + 1e-9)
				throw new ActionError('Jumlah diterima melebihi sisa pesanan');
			await requireLocation(db, context.workspaceId, entry.locationId);
			await db.insert(stockMovements).values({
				workspaceId: context.workspaceId,
				productId: line.productId,
				qtyDelta: entry.qty,
				reason: 'penerimaan',
				sourceKey: `proposal:${context.proposalId}:${line.id}`,
				poLineId: line.id,
				locationId: entry.locationId ?? null,
				batch: entry.batch ?? null,
				expiresOn: entry.expiresOn ?? null,
				...provenance(context)
			});
			await db
				.update(purchaseOrderLines)
				.set({ receivedQty: sql`${purchaseOrderLines.receivedQty} + ${entry.qty}::numeric` })
				.where(
					and(
						eq(purchaseOrderLines.workspaceId, context.workspaceId),
						eq(purchaseOrderLines.id, line.id)
					)
				);
			received.set(line.id, Number(entry.qty));
		}

		const complete = lines.every(
			(line) => Number(line.receivedQty) + (received.get(line.id) ?? 0) >= Number(line.qty) - 1e-9
		);
		const status = complete ? 'selesai' : 'dipesan';
		await db
			.update(purchaseOrders)
			.set({ status, version: sql`${purchaseOrders.version} + 1`, updatedAt: sql`now()` })
			.where(
				and(eq(purchaseOrders.workspaceId, context.workspaceId), eq(purchaseOrders.id, params.poId))
			);
		return {
			entityType: 'purchase_order',
			entityId: params.poId,
			before: { status: 'dipesan' },
			after: { status, number: order.number, linesReceived: params.lines.length }
		};
	}
});

const stockLocationCreate = define({
	type: 'stock_location.create',
	risk: 'R1',
	schema: z.object({ name: text(80), parentId: z.uuid().optional() }).strict(),
	describe: (params) => ({
		summary: `Tambah lokasi stok "${params.name}"`,
		impacts: ['Membuat satu lokasi penyimpanan baru. Tidak mengubah angka stok.']
	}),
	execute: async (db, params, context) => {
		if (params.parentId) {
			const [parent] = await db
				.select({ id: stockLocations.id })
				.from(stockLocations)
				.where(
					and(
						eq(stockLocations.workspaceId, context.workspaceId),
						eq(stockLocations.id, params.parentId)
					)
				);
			if (!parent) throw new ActionError('Lokasi induk tidak ditemukan');
		}
		const [row] = await db
			.insert(stockLocations)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.returning({ id: stockLocations.id, name: stockLocations.name });
		return { entityType: 'stock_location', entityId: row.id, before: null, after: row };
	}
});

const stockAdjust = define({
	type: 'stock.adjust',
	risk: 'R2',
	schema: z
		.object({
			productId: z.uuid(),
			qtyDelta: signedQuantity,
			reason: z.enum(['penyesuaian', 'rusak']),
			note: optionalText(300),
			locationId: z.uuid().optional(),
			batch: optionalText(60),
			expiresOn: z.iso.date().optional()
		})
		.strict()
		.refine((value) => value.reason !== 'rusak' || value.qtyDelta.startsWith('-')),
	describe: async (params, db) => {
		const [product] = await db
			.select({ name: products.name, unit: products.unit })
			.from(products)
			.where(eq(products.id, params.productId));
		const label = params.reason === 'rusak' ? 'Catat barang rusak' : 'Sesuaikan stok';
		const sign = params.qtyDelta.startsWith('-') ? '' : '+';
		return {
			summary:
				`${label}: ${product?.name ?? 'produk'}, ${sign}${params.qtyDelta} ${product?.unit ?? ''}`.trim(),
			impacts: [
				'Mengubah angka stok produk ini.',
				'Tercatat sebagai pergerakan baru di buku stok, bukan menimpa angka lama.'
			]
		};
	},
	baseTargets: (params) => [{ table: 'products', id: params.productId }],
	execute: async (db, params, context) => {
		const locked = await db
			.select({ id: products.id, name: products.name, archivedAt: products.archivedAt })
			.from(products)
			.where(and(eq(products.workspaceId, context.workspaceId), eq(products.id, params.productId)))
			.for('update');
		const product = locked[0];
		if (!product || product.archivedAt)
			throw new ActionError('Produk tidak ditemukan atau sudah diarsipkan');

		await requireLocation(db, context.workspaceId, params.locationId);

		const balance = await db.execute<{ on_hand: string; bucket: string }>(sql`
			SELECT COALESCE(SUM(qty_delta), 0) AS on_hand,
				COALESCE(SUM(qty_delta) FILTER (WHERE location_id IS NOT DISTINCT FROM ${params.locationId ?? null}::uuid
					AND batch IS NOT DISTINCT FROM ${params.batch ?? null}::text
					AND expires_on IS NOT DISTINCT FROM ${params.expiresOn ?? null}::date), 0) AS bucket
			FROM stock_movements
			WHERE workspace_id = ${context.workspaceId} AND product_id = ${params.productId}
		`);
		const before = Number(balance.rows[0].on_hand);
		const delta = Number(params.qtyDelta);
		if (Number(balance.rows[0].bucket) + delta < 0)
			throw new ActionError('Stok di lokasi dan batch ini tidak boleh menjadi negatif');
		const after = before + delta;

		const [movement] = await db
			.insert(stockMovements)
			.values({
				workspaceId: context.workspaceId,
				productId: params.productId,
				qtyDelta: params.qtyDelta,
				reason: params.reason,
				sourceKey: `proposal:${context.proposalId}`,
				note: params.note ?? null,
				locationId: params.locationId ?? null,
				batch: params.batch ?? null,
				expiresOn: params.expiresOn ?? null,
				...provenance(context)
			})
			.returning({ id: stockMovements.id });
		await db
			.update(products)
			.set({ version: sql`${products.version} + 1`, updatedAt: sql`now()` })
			.where(and(eq(products.workspaceId, context.workspaceId), eq(products.id, params.productId)));
		return {
			entityType: 'product',
			entityId: params.productId,
			before: { quantityOnHand: before },
			after: { quantityOnHand: after, movementId: movement.id }
		};
	}
});

const phoneE164 = z.string().regex(/^\+[1-9]\d{6,14}$/);

const staffCreate = define({
	type: 'staff.create',
	risk: 'R1',
	schema: z
		.object({
			name: text(120),
			phoneE164: phoneE164.optional(),
			roleTitle: optionalText(80),
			notes: optionalText(1000)
		})
		.strict(),
	describe: (params) => ({
		summary: `Tambah staf "${params.name}"`,
		impacts: ['Membuat satu data staf baru. Bisa diarsipkan lagi.']
	}),
	execute: async (db, params, context) => {
		const [row] = await db
			.insert(staffMembers)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.returning({ id: staffMembers.id, name: staffMembers.name, version: staffMembers.version });
		return { entityType: 'staff_member', entityId: row.id, before: null, after: row };
	}
});

const staffUpdate = define({
	type: 'staff.update',
	risk: 'R1',
	schema: z
		.object({
			staffId: z.uuid(),
			version: z.number().int().min(1),
			name: text(120).optional(),
			phoneE164: phoneE164.nullable().optional(),
			roleTitle: nullableText(80),
			notes: nullableText(1000)
		})
		.strict(),
	baseTargets: (params) => [{ table: 'staff_members', id: params.staffId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: staffMembers.name })
			.from(staffMembers)
			.where(eq(staffMembers.id, params.staffId));
		return {
			summary: `Ubah staf "${params.name ?? row?.name ?? ''}"`,
			impacts: ['Mengubah data satu staf. Nilai sebelumnya tercatat di Audit.']
		};
	},
	execute: async (db, params, context) => {
		const { staffId, version, ...changes } = params;
		const [before] = await db
			.select({ version: staffMembers.version, archivedAt: staffMembers.archivedAt })
			.from(staffMembers)
			.where(and(eq(staffMembers.workspaceId, context.workspaceId), eq(staffMembers.id, staffId)))
			.for('update');
		if (!before || before.archivedAt) throw new ActionError('Staf tidak ditemukan');
		if (before.version !== version)
			throw new ActionError('Staf sudah berubah. Muat ulang lalu coba lagi.');
		const patch = Object.fromEntries(
			Object.entries(changes).filter(([, value]) => value !== undefined)
		);
		await db
			.update(staffMembers)
			.set({ ...patch, version: sql`${staffMembers.version} + 1`, updatedAt: sql`now()` })
			.where(and(eq(staffMembers.workspaceId, context.workspaceId), eq(staffMembers.id, staffId)));
		return {
			entityType: 'staff_member',
			entityId: staffId,
			before: { version },
			after: { version: version + 1, changed: Object.keys(patch) }
		};
	}
});

const staffArchive = define({
	type: 'staff.archive',
	risk: 'R1',
	schema: z.object({ staffId: z.uuid(), version: z.number().int().min(1) }).strict(),
	baseTargets: (params) => [{ table: 'staff_members', id: params.staffId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: staffMembers.name })
			.from(staffMembers)
			.where(eq(staffMembers.id, params.staffId));
		return {
			summary: `Arsipkan staf "${row?.name ?? ''}"`,
			impacts: ['Staf disembunyikan dari daftar dan tidak bisa diberi shift baru.']
		};
	},
	execute: async (db, params, context) => {
		const [before] = await db
			.select({ version: staffMembers.version, archivedAt: staffMembers.archivedAt })
			.from(staffMembers)
			.where(
				and(eq(staffMembers.workspaceId, context.workspaceId), eq(staffMembers.id, params.staffId))
			)
			.for('update');
		if (!before || before.archivedAt) throw new ActionError('Staf tidak ditemukan');
		if (before.version !== params.version)
			throw new ActionError('Staf sudah berubah. Muat ulang lalu coba lagi.');
		await db
			.update(staffMembers)
			.set({
				archivedAt: sql`now()`,
				version: sql`${staffMembers.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(staffMembers.workspaceId, context.workspaceId), eq(staffMembers.id, params.staffId))
			);
		return {
			entityType: 'staff_member',
			entityId: params.staffId,
			before: { version: before.version, archived: false },
			after: { version: before.version + 1, archived: true }
		};
	}
});

const clockTime = z.string().regex(clockPattern);

const shiftTypeCreate = define({
	type: 'shift_type.create',
	risk: 'R1',
	schema: z
		.object({ name: text(60), startTime: clockTime, endTime: clockTime })
		.strict()
		.refine((params) => params.startTime !== params.endTime, {
			path: ['endTime'],
			message: 'Jam selesai harus berbeda dari jam mulai'
		}),
	describe: (params) => ({
		summary: `Tambah jenis shift "${params.name}" ${params.startTime}-${params.endTime}`,
		impacts: ['Membuat satu jenis shift baru. Bisa diarsipkan lagi.']
	}),
	execute: async (db, params, context) => {
		const [row] = await db
			.insert(shiftTypes)
			.values({ workspaceId: context.workspaceId, ...params, ...provenance(context) })
			.returning({ id: shiftTypes.id, name: shiftTypes.name, version: shiftTypes.version });
		return { entityType: 'shift_type', entityId: row.id, before: null, after: row };
	}
});

const shiftTypeUpdate = define({
	type: 'shift_type.update',
	risk: 'R1',
	schema: z
		.object({
			shiftTypeId: z.uuid(),
			version: z.number().int().min(1),
			name: text(60).optional(),
			startTime: clockTime.optional(),
			endTime: clockTime.optional()
		})
		.strict(),
	baseTargets: (params) => [{ table: 'shift_types', id: params.shiftTypeId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: shiftTypes.name })
			.from(shiftTypes)
			.where(eq(shiftTypes.id, params.shiftTypeId));
		return {
			summary: `Ubah jenis shift "${params.name ?? row?.name ?? ''}"`,
			impacts: [
				'Jam baru hanya berlaku untuk shift yang ditambahkan sesudahnya. Shift yang sudah ada tidak berubah.'
			]
		};
	},
	execute: async (db, params, context) => {
		const { shiftTypeId, version, ...changes } = params;
		const [before] = await db
			.select({
				version: shiftTypes.version,
				archivedAt: shiftTypes.archivedAt,
				startTime: shiftTypes.startTime,
				endTime: shiftTypes.endTime
			})
			.from(shiftTypes)
			.where(and(eq(shiftTypes.workspaceId, context.workspaceId), eq(shiftTypes.id, shiftTypeId)))
			.for('update');
		if (!before || before.archivedAt) throw new ActionError('Jenis shift tidak ditemukan');
		if (before.version !== version)
			throw new ActionError('Jenis shift sudah berubah. Muat ulang lalu coba lagi.');
		if (
			(changes.startTime ?? clock(before.startTime)) === (changes.endTime ?? clock(before.endTime))
		)
			throw new ActionError('Jam selesai harus berbeda dari jam mulai');
		const patch = Object.fromEntries(
			Object.entries(changes).filter(([, value]) => value !== undefined)
		);
		await db
			.update(shiftTypes)
			.set({ ...patch, version: sql`${shiftTypes.version} + 1`, updatedAt: sql`now()` })
			.where(and(eq(shiftTypes.workspaceId, context.workspaceId), eq(shiftTypes.id, shiftTypeId)));
		return {
			entityType: 'shift_type',
			entityId: shiftTypeId,
			before: { version },
			after: { version: version + 1, changed: Object.keys(patch) }
		};
	}
});

const shiftTypeArchive = define({
	type: 'shift_type.archive',
	risk: 'R1',
	schema: z.object({ shiftTypeId: z.uuid(), version: z.number().int().min(1) }).strict(),
	baseTargets: (params) => [{ table: 'shift_types', id: params.shiftTypeId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: shiftTypes.name })
			.from(shiftTypes)
			.where(eq(shiftTypes.id, params.shiftTypeId));
		return {
			summary: `Arsipkan jenis shift "${row?.name ?? ''}"`,
			impacts: [
				'Jenis shift tidak bisa dipakai untuk shift baru. Shift yang sudah ada tetap tampil.'
			]
		};
	},
	execute: async (db, params, context) => {
		const [before] = await db
			.select({ version: shiftTypes.version, archivedAt: shiftTypes.archivedAt })
			.from(shiftTypes)
			.where(
				and(eq(shiftTypes.workspaceId, context.workspaceId), eq(shiftTypes.id, params.shiftTypeId))
			)
			.for('update');
		if (!before || before.archivedAt) throw new ActionError('Jenis shift tidak ditemukan');
		if (before.version !== params.version)
			throw new ActionError('Jenis shift sudah berubah. Muat ulang lalu coba lagi.');
		await db
			.update(shiftTypes)
			.set({
				archivedAt: sql`now()`,
				version: sql`${shiftTypes.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(shiftTypes.workspaceId, context.workspaceId), eq(shiftTypes.id, params.shiftTypeId))
			);
		return {
			entityType: 'shift_type',
			entityId: params.shiftTypeId,
			before: { version: before.version, archived: false },
			after: { version: before.version + 1, archived: true }
		};
	}
});

const workDate = z.string().regex(datePattern).refine(isRealDate);

const shiftAssign = define({
	type: 'shift.assign',
	risk: 'R1',
	schema: z.object({ staffId: z.uuid(), shiftTypeId: z.uuid(), workDate }).strict(),
	baseTargets: (params) => [
		{ table: 'staff_members', id: params.staffId },
		{ table: 'shift_types', id: params.shiftTypeId }
	],
	describe: async (params, db) => {
		const [member] = await db
			.select({ name: staffMembers.name })
			.from(staffMembers)
			.where(eq(staffMembers.id, params.staffId));
		const [type] = await db
			.select({ name: shiftTypes.name })
			.from(shiftTypes)
			.where(eq(shiftTypes.id, params.shiftTypeId));
		return {
			summary: `Jadwalkan ${member?.name ?? ''} shift ${type?.name ?? ''} pada ${params.workDate}`,
			impacts: ['Membuat satu shift berstatus draf. Draf bisa dihapus sebelum roster dirilis.']
		};
	},
	execute: async (db, params, context) => {
		const [member] = await db
			.select({ archivedAt: staffMembers.archivedAt })
			.from(staffMembers)
			.where(
				and(eq(staffMembers.workspaceId, context.workspaceId), eq(staffMembers.id, params.staffId))
			)
			.for('update');
		if (!member || member.archivedAt) throw new ActionError('Staf tidak ditemukan');
		const [type] = await db
			.select({
				archivedAt: shiftTypes.archivedAt,
				startTime: shiftTypes.startTime,
				endTime: shiftTypes.endTime
			})
			.from(shiftTypes)
			.where(
				and(eq(shiftTypes.workspaceId, context.workspaceId), eq(shiftTypes.id, params.shiftTypeId))
			)
			.for('share');
		if (!type || type.archivedAt) throw new ActionError('Jenis shift tidak ditemukan');
		const candidate = {
			workDate: params.workDate,
			startTime: type.startTime,
			endTime: type.endTime
		};
		const neighbours = await db
			.select({
				workDate: shiftAssignments.workDate,
				startTime: shiftAssignments.startTime,
				endTime: shiftAssignments.endTime
			})
			.from(shiftAssignments)
			.where(
				and(
					eq(shiftAssignments.workspaceId, context.workspaceId),
					eq(shiftAssignments.staffId, params.staffId),
					gte(shiftAssignments.workDate, shiftDate(params.workDate, -1)),
					lt(shiftAssignments.workDate, shiftDate(params.workDate, 2))
				)
			);
		const clash = neighbours.find((existing) => shiftsOverlap(candidate, existing));
		if (clash)
			throw new ActionError(
				`Staf sudah punya shift ${clock(clash.startTime)}-${clock(clash.endTime)} pada ${clash.workDate} yang bertabrakan`
			);
		const [row] = await db
			.insert(shiftAssignments)
			.values({
				workspaceId: context.workspaceId,
				...params,
				startTime: type.startTime,
				endTime: type.endTime,
				...provenance(context)
			})
			.returning({
				id: shiftAssignments.id,
				workDate: shiftAssignments.workDate,
				version: shiftAssignments.version
			});
		return { entityType: 'shift_assignment', entityId: row.id, before: null, after: row };
	}
});

const shiftRemove = define({
	type: 'shift.remove',
	risk: 'R1',
	schema: z.object({ shiftId: z.uuid(), version: z.number().int().min(1) }).strict(),
	baseTargets: (params) => [{ table: 'shift_assignments', id: params.shiftId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: staffMembers.name, workDate: shiftAssignments.workDate })
			.from(shiftAssignments)
			.innerJoin(
				staffMembers,
				and(
					eq(staffMembers.workspaceId, shiftAssignments.workspaceId),
					eq(staffMembers.id, shiftAssignments.staffId)
				)
			)
			.where(eq(shiftAssignments.id, params.shiftId));
		return {
			summary: `Hapus shift ${row?.name ?? ''} pada ${row?.workDate ?? ''}`,
			impacts: ['Menghapus satu shift draf. Shift yang sudah dirilis tidak bisa dihapus.']
		};
	},
	execute: async (db, params, context) => {
		const [before] = await db
			.select({
				version: shiftAssignments.version,
				status: shiftAssignments.status,
				staffId: shiftAssignments.staffId,
				workDate: shiftAssignments.workDate,
				startTime: shiftAssignments.startTime,
				endTime: shiftAssignments.endTime
			})
			.from(shiftAssignments)
			.where(
				and(
					eq(shiftAssignments.workspaceId, context.workspaceId),
					eq(shiftAssignments.id, params.shiftId)
				)
			)
			.for('update');
		if (!before) throw new ActionError('Shift tidak ditemukan');
		if (before.version !== params.version)
			throw new ActionError('Shift sudah berubah. Muat ulang lalu coba lagi.');
		if (before.status !== 'draf')
			throw new ActionError('Shift sudah dirilis dan tidak bisa dihapus');
		await db
			.delete(shiftAssignments)
			.where(
				and(
					eq(shiftAssignments.workspaceId, context.workspaceId),
					eq(shiftAssignments.id, params.shiftId)
				)
			);
		const { version, status, ...removed } = before;
		return {
			entityType: 'shift_assignment',
			entityId: params.shiftId,
			before: { version, status, ...removed },
			after: null
		};
	}
});

const rosterRelease = define({
	type: 'roster.release',
	risk: 'R2',
	schema: z
		.object({
			month: z.string().regex(monthPattern),
			shiftIds: z.array(z.uuid()).min(1).max(1000)
		})
		.strict()
		.refine((params) => new Set(params.shiftIds).size === params.shiftIds.length, {
			path: ['shiftIds']
		}),
	baseTargets: (params) =>
		[...params.shiftIds].sort().map((id) => ({ table: 'shift_assignments' as const, id })),
	describe: (params) => ({
		summary: `Rilis roster ${monthLabel(params.month)}: ${params.shiftIds.length} shift`,
		impacts: [
			'Semua shift draf bulan itu menjadi dirilis dan tidak bisa diubah atau dihapus lagi.',
			'Jadwal belum dikirim ke staf. Pengiriman ke staf belum tersedia.'
		]
	}),
	execute: async (db, params, context) => {
		const { first, nextFirst } = monthBounds(params.month);
		const drafts = await db
			.select({ id: shiftAssignments.id })
			.from(shiftAssignments)
			.where(
				and(
					eq(shiftAssignments.workspaceId, context.workspaceId),
					eq(shiftAssignments.status, 'draf'),
					gte(shiftAssignments.workDate, first),
					lt(shiftAssignments.workDate, nextFirst)
				)
			)
			.orderBy(shiftAssignments.id)
			.for('update');
		if (drafts.length === 0) throw new ActionError('Tidak ada shift draf di bulan itu');
		const requested = new Set(params.shiftIds);
		if (drafts.length !== requested.size || drafts.some((draft) => !requested.has(draft.id)))
			throw new ActionError('Draf roster bulan itu sudah berubah. Buat usulan rilis yang baru.');
		await db
			.update(shiftAssignments)
			.set({
				status: 'dirilis',
				version: sql`${shiftAssignments.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(shiftAssignments.workspaceId, context.workspaceId),
					inArray(shiftAssignments.id, params.shiftIds)
				)
			);
		return {
			entityType: 'roster',
			entityId: context.proposalId,
			before: { month: params.month, status: 'draf', shifts: drafts.length },
			after: { month: params.month, status: 'dirilis', shifts: drafts.length }
		};
	}
});

export const forbiddenActions = new Set([
	'payment.transfer',
	'payment.refund',
	'payout.release',
	'erp.restructure',
	'data.purge'
]);

const registry = new Map<string, ActionDefinition>(
	[
		organizationCreate,
		contactCreate,
		contactUpdate,
		contactArchive,
		organizationUpdate,
		organizationArchive,
		leadCreate,
		leadSetStatus,
		leadConvert,
		dealCreate,
		dealMoveStage,
		productCreate,
		productSetPrice,
		posterCreateDraft,
		posterUpdateSlots,
		posterApprove,
		supplierCreate,
		supplierPriceSet,
		poCreateDraft,
		poPlace,
		poReceive,
		stockLocationCreate,
		stockAdjust,
		staffCreate,
		staffUpdate,
		staffArchive,
		shiftTypeCreate,
		shiftTypeUpdate,
		shiftTypeArchive,
		shiftAssign,
		shiftRemove,
		rosterRelease
	].map((definition) => [definition.type, definition])
);

export function findAction(type: string) {
	return registry.get(type);
}

export function registeredActionTypes() {
	return [...registry.keys()];
}
