import { createHash } from 'node:crypto';
import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	cashAccounts,
	cashCategories,
	cashImportBatches,
	cashImportRows,
	cashReconciliationItems,
	cashReconciliations,
	cashTransactions,
	contactIdentities,
	contacts,
	deals,
	leads,
	organizations,
	posterFiles,
	posters,
	products,
	purchaseOrderLines,
	purchaseOrders,
	salesImportBatches,
	salesImportRows,
	salesOrderLines,
	salesOrders,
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
	cashAccountTypeLabels,
	cashAccountTypes,
	cashCategoryKindLabels,
	cashCategoryKinds,
	cashInKinds,
	cashOutKinds,
	cashTransactionKindLabels
} from '../../cash/ledger.js';
import { classifyCashImportRows } from '../../cash/import.js';
import { hasCensoredBuyer, maskTail, normalizeChannelHandle } from '../../sales/censor.js';
import {
	MAX_IMPORT_ROWS,
	classifyImportRows,
	importChannels,
	importCommitModes
} from '../../sales/import.js';
import {
	canTransitionSalesStatus,
	salesChannelLabels,
	salesChannels,
	salesOrderStatusLabels,
	settableSalesStatuses,
	type SalesOrderStatus
} from '../../sales/orders.js';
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
import {
	ActionError,
	type ActionContext,
	type ActionDefinition,
	type BaseTarget
} from './types.js';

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
	userOnly?: boolean;
	riskFor?: ActionDefinition<Params>['riskFor'];
	schema: z.ZodType<Params>;
	describe: ActionDefinition<Params>['describe'];
	baseTargets?: ActionDefinition<Params>['baseTargets'];
	resolveBaseTargets?: ActionDefinition<Params>['resolveBaseTargets'];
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

function toMillis(value: string | number) {
	return Math.round(Number(value) * 1000);
}

function fromMillis(value: number) {
	return (value / 1000).toFixed(3).replace(/\.?0+$/, '');
}

async function salesOrderStockTargets(
	db: Database,
	orderId: string,
	lineIds: string[]
): Promise<BaseTarget[]> {
	const rows = await db
		.select({ productId: salesOrderLines.productId })
		.from(salesOrderLines)
		.where(and(eq(salesOrderLines.orderId, orderId), inArray(salesOrderLines.id, lineIds)));
	const productIds = [...new Set(rows.map((row) => row.productId))].sort();
	return [
		{ table: 'sales_orders', id: orderId },
		...productIds.map((id) => ({ table: 'products' as const, id }))
	];
}

const salesOrderLineInput = z
	.object({
		productId: z.uuid(),
		qty: quantity.refine((value) => Number(value) > 0),
		unitPriceIdr: priceIdr
	})
	.strict();

const salesOrderCreate = define({
	type: 'sales_order.create',
	risk: 'R1',
	schema: z
		.object({
			channel: z.enum(salesChannels),
			externalRef: optionalText(120),
			contactId: z.uuid().optional(),
			buyerName: optionalText(120),
			buyerPhone: optionalText(32),
			buyerHandle: optionalText(120),
			orderedOn: z.iso.date().optional(),
			targetOn: z.iso.date().optional(),
			note: optionalText(500),
			lines: z
				.array(salesOrderLineInput)
				.min(1)
				.max(50)
				.refine((lines) => new Set(lines.map((line) => line.productId)).size === lines.length)
		})
		.strict()
		.refine((value) => Boolean(value.buyerName || value.contactId), { path: ['buyerName'] }),
	describe: async (params, db) => {
		const total = await orderTotal(db, params.lines);
		const channel = salesChannelLabels[params.channel];
		return {
			summary: `Buat pesanan ${channel}: ${params.lines.length} barang, ${rupiah(total)}`,
			impacts: [
				'Membuat satu pesanan berstatus Menunggu. Stok belum berubah.',
				'Baris pesanan tidak dapat diubah setelah dibuat.'
			]
		};
	},
	execute: async (db, params, context) => {
		let buyerName = params.buyerName;
		let buyerPhone = params.buyerPhone ?? null;
		if (params.contactId) {
			const [contact] = await db
				.select({
					id: contacts.id,
					name: contacts.name,
					phoneE164: contacts.phoneE164,
					archivedAt: contacts.archivedAt
				})
				.from(contacts)
				.where(
					and(eq(contacts.workspaceId, context.workspaceId), eq(contacts.id, params.contactId))
				);
			if (!contact || contact.archivedAt)
				throw new ActionError('Kontak tidak ditemukan atau sudah diarsipkan');
			buyerName ??= contact.name;
			buyerPhone ??= contact.phoneE164 ?? null;
		}
		if (!buyerName) throw new ActionError('Nama pembeli wajib diisi');

		const buyerCensored = hasCensoredBuyer({
			buyerName,
			buyerPhone,
			buyerHandle: params.buyerHandle
		});
		if (buyerCensored && params.contactId)
			throw new ActionError('Pembeli tersensor tidak boleh ditautkan ke kontak');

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

		await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`so:${context.workspaceId}`}))`);
		const next = await db.execute<{ seq: number }>(sql`
			SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM sales_orders WHERE workspace_id = ${context.workspaceId}
		`);
		const seq = Number(next.rows[0].seq);
		const orderNumber = `SO-${String(seq).padStart(4, '0')}`;
		const total = await orderTotal(db, params.lines);
		const prov = provenance(context);
		const inserted = await db.execute<{ id: string; number: string }>(sql`
			INSERT INTO sales_orders (
				workspace_id, seq, number, channel, external_ref, contact_id,
				buyer_name, buyer_phone, buyer_handle, buyer_censored,
				total_idr, ordered_on, target_on, note,
				created_by_type, created_by_id, created_by_proposal_id
			) VALUES (
				${context.workspaceId},
				${seq},
				${orderNumber},
				${params.channel},
				${params.externalRef ?? null},
				${params.contactId ?? null},
				${buyerName},
				${buyerPhone},
				${params.buyerHandle ?? null},
				${buyerCensored},
				${total},
				COALESCE(${params.orderedOn ?? null}::date, CURRENT_DATE),
				${params.targetOn ?? null}::date,
				${params.note ?? null},
				${prov.createdByType},
				${prov.createdById},
				${prov.createdByProposalId}
			)
			ON CONFLICT (workspace_id, channel, lower(external_ref))
			WHERE external_ref IS NOT NULL
			DO NOTHING
			RETURNING id, number
		`);
		const order = inserted.rows[0];
		if (!order) throw new ActionError('Nomor referensi kanal sudah dipakai pesanan lain');

		await db.insert(salesOrderLines).values(
			params.lines.map((line) => ({
				workspaceId: context.workspaceId,
				orderId: order.id,
				productId: line.productId,
				qty: line.qty,
				unitPriceIdr: line.unitPriceIdr
			}))
		);

		return {
			entityType: 'sales_order',
			entityId: order.id,
			before: null,
			after: {
				number: order.number,
				channel: params.channel,
				status: 'menunggu',
				totalIdr: total,
				buyerCensored,
				lines: params.lines.length
			}
		};
	}
});

const salesOrderSetStatus = define({
	type: 'sales_order.set_status',
	risk: 'R1',
	riskFor: (params) =>
		params.status === 'selesai' || params.status === 'dibatalkan' ? 'R2' : 'R1',
	schema: z
		.object({
			orderId: z.uuid(),
			status: z.enum(settableSalesStatuses)
		})
		.strict(),
	describe: async (params, db) => {
		const [order] = await db
			.select({ number: salesOrders.number, status: salesOrders.status })
			.from(salesOrders)
			.where(eq(salesOrders.id, params.orderId));
		const nextLabel = salesOrderStatusLabels[params.status];
		return {
			summary: `Ubah status ${order?.number ?? 'pesanan'} ke ${nextLabel}`,
			impacts:
				params.status === 'dibatalkan'
					? ['Membatalkan pesanan secara final. Tidak ada stok yang berubah.']
					: params.status === 'selesai'
						? ['Menandai pesanan selesai setelah semua barang dikirim.']
						: [`Mengubah status pesanan menjadi ${nextLabel}.`]
		};
	},
	baseTargets: (params) => [{ table: 'sales_orders', id: params.orderId }],
	execute: async (db, params, context) => {
		const [order] = await db
			.select({
				id: salesOrders.id,
				number: salesOrders.number,
				status: salesOrders.status
			})
			.from(salesOrders)
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			)
			.for('update');
		if (!order) throw new ActionError('Pesanan tidak ditemukan');

		const lines = await db
			.select({ qty: salesOrderLines.qty, shippedQty: salesOrderLines.shippedQty })
			.from(salesOrderLines)
			.where(
				and(
					eq(salesOrderLines.workspaceId, context.workspaceId),
					eq(salesOrderLines.orderId, params.orderId)
				)
			);
		const totalShipped = lines.reduce((sum, line) => sum + toMillis(line.shippedQty), 0);
		const allShipped =
			lines.length > 0 && lines.every((line) => toMillis(line.shippedQty) >= toMillis(line.qty));

		if (
			!canTransitionSalesStatus(order.status as SalesOrderStatus, params.status, {
				totalShipped,
				allShipped
			})
		) {
			throw new ActionError(
				`Status tidak bisa diubah dari ${salesOrderStatusLabels[order.status as SalesOrderStatus] ?? order.status} ke ${salesOrderStatusLabels[params.status]}`
			);
		}

		await db
			.update(salesOrders)
			.set({
				status: params.status,
				version: sql`${salesOrders.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			);

		return {
			entityType: 'sales_order',
			entityId: params.orderId,
			before: { status: order.status },
			after: { status: params.status, number: order.number }
		};
	}
});

const salesOrderMovementLine = z
	.object({
		lineId: z.uuid(),
		qty: quantity.refine((value) => Number(value) > 0),
		locationId: z.uuid().optional(),
		batch: optionalText(60),
		expiresOn: z.iso.date().optional()
	})
	.strict();

const salesOrderShip = define({
	type: 'sales_order.ship',
	risk: 'R2',
	schema: z
		.object({
			orderId: z.uuid(),
			lines: z
				.array(salesOrderMovementLine)
				.min(1)
				.max(50)
				.refine((lines) => new Set(lines.map((line) => line.lineId)).size === lines.length)
		})
		.strict(),
	describe: async (params, db) => {
		const [order] = await db
			.select({ number: salesOrders.number })
			.from(salesOrders)
			.where(eq(salesOrders.id, params.orderId));
		return {
			summary: `Kirim barang ${order?.number ?? 'pesanan'}: ${params.lines.length} baris`,
			impacts: [
				'Memotong stok produk sesuai jumlah dikirim (eksplisit atau FEFO otomatis).',
				'Status menjadi Dikirim bila semua baris penuh, atau Diproses bila parsial.'
			]
		};
	},
	resolveBaseTargets: (params, db) =>
		salesOrderStockTargets(
			db,
			params.orderId,
			params.lines.map((line) => line.lineId)
		),
	execute: async (db, params, context) => {
		const [order] = await db
			.select({
				id: salesOrders.id,
				number: salesOrders.number,
				status: salesOrders.status
			})
			.from(salesOrders)
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			)
			.for('update');
		if (!order) throw new ActionError('Pesanan tidak ditemukan');
		if (order.status !== 'menunggu' && order.status !== 'diproses')
			throw new ActionError('Pesanan hanya bisa dikirim saat berstatus Menunggu atau Diproses');

		const lines = await db
			.select()
			.from(salesOrderLines)
			.where(
				and(
					eq(salesOrderLines.workspaceId, context.workspaceId),
					eq(salesOrderLines.orderId, params.orderId)
				)
			)
			.for('update');
		const byId = new Map(lines.map((line) => [line.id, line]));
		const productIdSet = new Set<string>();

		for (const entry of params.lines) {
			const line = byId.get(entry.lineId);
			if (!line) throw new ActionError('Baris pesanan tidak ditemukan');
			const remaining = toMillis(line.qty) - toMillis(line.shippedQty);
			if (toMillis(entry.qty) > remaining)
				throw new ActionError('Jumlah dikirim melebihi sisa pesanan');
			productIdSet.add(line.productId);
		}

		const sortedProductIds = [...productIdSet].sort();
		const lockedProducts = await db
			.select({ id: products.id, archivedAt: products.archivedAt })
			.from(products)
			.where(
				and(eq(products.workspaceId, context.workspaceId), inArray(products.id, sortedProductIds))
			)
			.orderBy(products.id)
			.for('update');
		if (
			lockedProducts.length !== sortedProductIds.length ||
			lockedProducts.some((p) => p.archivedAt)
		)
			throw new ActionError('Ada produk yang tidak ditemukan atau sudah diarsipkan');

		const shippedDelta = new Map<string, number>();

		for (const entry of params.lines) {
			const line = byId.get(entry.lineId)!;
			const need = toMillis(entry.qty);
			const explicit = Boolean(entry.locationId || entry.batch || entry.expiresOn);

			if (explicit) {
				await requireLocation(db, context.workspaceId, entry.locationId);
				const balance = await db.execute<{ bucket: string }>(sql`
					SELECT COALESCE(SUM(qty_delta), 0)::text AS bucket
					FROM stock_movements
					WHERE workspace_id = ${context.workspaceId}
						AND product_id = ${line.productId}
						AND location_id IS NOT DISTINCT FROM ${entry.locationId ?? null}::uuid
						AND batch IS NOT DISTINCT FROM ${entry.batch ?? null}::text
						AND expires_on IS NOT DISTINCT FROM ${entry.expiresOn ?? null}::date
				`);
				if (toMillis(balance.rows[0].bucket) < need)
					throw new ActionError('Stok di lokasi dan batch ini tidak mencukupi');

				await db.insert(stockMovements).values({
					workspaceId: context.workspaceId,
					productId: line.productId,
					qtyDelta: `-${fromMillis(need)}`,
					reason: 'penjualan',
					sourceKey: `proposal:${context.proposalId}:${line.id}:0`,
					soLineId: line.id,
					locationId: entry.locationId ?? null,
					batch: entry.batch ?? null,
					expiresOn: entry.expiresOn ?? null,
					...provenance(context)
				});
			} else {
				const buckets = await db.execute<{
					location_id: string | null;
					batch: string | null;
					expires_on: string | null;
					qty: string;
				}>(sql`
					SELECT location_id, batch, expires_on::text AS expires_on, SUM(qty_delta)::text AS qty
					FROM stock_movements
					WHERE workspace_id = ${context.workspaceId}
						AND product_id = ${line.productId}
					GROUP BY location_id, batch, expires_on
					HAVING SUM(qty_delta) > 0
					ORDER BY expires_on ASC NULLS LAST, location_id ASC NULLS LAST, batch ASC NULLS LAST
				`);
				let remainingNeed = need;
				const allocations: {
					locationId: string | null;
					batch: string | null;
					expiresOn: string | null;
					amount: number;
				}[] = [];

				for (const bucket of buckets.rows) {
					if (remainingNeed <= 0) break;
					const available = toMillis(bucket.qty);
					if (available <= 0) continue;
					const take = Math.min(available, remainingNeed);
					allocations.push({
						locationId: bucket.location_id,
						batch: bucket.batch,
						expiresOn: bucket.expires_on,
						amount: take
					});
					remainingNeed -= take;
				}
				if (remainingNeed > 0) throw new ActionError('Stok produk tidak mencukupi untuk dikirim');

				for (let index = 0; index < allocations.length; index++) {
					const alloc = allocations[index];
					await db.insert(stockMovements).values({
						workspaceId: context.workspaceId,
						productId: line.productId,
						qtyDelta: `-${fromMillis(alloc.amount)}`,
						reason: 'penjualan',
						sourceKey: `proposal:${context.proposalId}:${line.id}:${index}`,
						soLineId: line.id,
						locationId: alloc.locationId,
						batch: alloc.batch,
						expiresOn: alloc.expiresOn,
						...provenance(context)
					});
				}
			}

			await db
				.update(salesOrderLines)
				.set({ shippedQty: sql`${salesOrderLines.shippedQty} + ${entry.qty}::numeric` })
				.where(
					and(eq(salesOrderLines.workspaceId, context.workspaceId), eq(salesOrderLines.id, line.id))
				);
			shippedDelta.set(line.id, need);
		}

		await db
			.update(products)
			.set({ version: sql`${products.version} + 1`, updatedAt: sql`now()` })
			.where(
				and(eq(products.workspaceId, context.workspaceId), inArray(products.id, sortedProductIds))
			);

		const complete = lines.every(
			(line) => toMillis(line.shippedQty) + (shippedDelta.get(line.id) ?? 0) >= toMillis(line.qty)
		);
		const nextStatus: SalesOrderStatus = complete ? 'dikirim' : 'diproses';
		await db
			.update(salesOrders)
			.set({
				status: nextStatus,
				version: sql`${salesOrders.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			);

		return {
			entityType: 'sales_order',
			entityId: params.orderId,
			before: { status: order.status },
			after: { status: nextStatus, number: order.number, linesShipped: params.lines.length }
		};
	}
});

const salesOrderReturn = define({
	type: 'sales_order.return',
	risk: 'R2',
	schema: z
		.object({
			orderId: z.uuid(),
			lines: z
				.array(salesOrderMovementLine)
				.min(1)
				.max(50)
				.refine((lines) => new Set(lines.map((line) => line.lineId)).size === lines.length)
		})
		.strict(),
	describe: async (params, db) => {
		const [order] = await db
			.select({ number: salesOrders.number })
			.from(salesOrders)
			.where(eq(salesOrders.id, params.orderId));
		return {
			summary: `Catat retur ${order?.number ?? 'pesanan'}: ${params.lines.length} baris`,
			impacts: [
				'Mengembalikan stok ke bucket pengiriman asal di buku stok.',
				'Status menjadi Diretur bila seluruh barang terkirim diretur; retur parsial mempertahankan status pesanan.'
			]
		};
	},
	resolveBaseTargets: (params, db) =>
		salesOrderStockTargets(
			db,
			params.orderId,
			params.lines.map((line) => line.lineId)
		),
	execute: async (db, params, context) => {
		const [order] = await db
			.select({
				id: salesOrders.id,
				number: salesOrders.number,
				status: salesOrders.status
			})
			.from(salesOrders)
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			)
			.for('update');
		if (!order) throw new ActionError('Pesanan tidak ditemukan');
		if (order.status !== 'dikirim' && order.status !== 'selesai')
			throw new ActionError(
				'Retur hanya bisa dicatat untuk pesanan berstatus Dikirim atau Selesai'
			);

		const lines = await db
			.select()
			.from(salesOrderLines)
			.where(
				and(
					eq(salesOrderLines.workspaceId, context.workspaceId),
					eq(salesOrderLines.orderId, params.orderId)
				)
			)
			.for('update');
		const byId = new Map(lines.map((line) => [line.id, line]));
		const productIdSet = new Set<string>();

		for (const entry of params.lines) {
			const line = byId.get(entry.lineId);
			if (!line) throw new ActionError('Baris pesanan tidak ditemukan');
			const returnable = toMillis(line.shippedQty) - toMillis(line.returnedQty);
			if (toMillis(entry.qty) > returnable)
				throw new ActionError('Jumlah retur melebihi jumlah barang terkirim');
			productIdSet.add(line.productId);
		}

		const sortedProductIds = [...productIdSet].sort();
		await db
			.select({ id: products.id })
			.from(products)
			.where(
				and(eq(products.workspaceId, context.workspaceId), inArray(products.id, sortedProductIds))
			)
			.orderBy(products.id)
			.for('update');

		const returnedDelta = new Map<string, number>();

		for (const entry of params.lines) {
			const line = byId.get(entry.lineId)!;
			const need = toMillis(entry.qty);
			const explicit = Boolean(entry.locationId || entry.batch || entry.expiresOn);

			const shippedBuckets = await db.execute<{
				location_id: string | null;
				batch: string | null;
				expires_on: string | null;
				unreturned: string;
			}>(sql`
				SELECT location_id, batch, expires_on::text AS expires_on, SUM(-qty_delta)::text AS unreturned
				FROM stock_movements
				WHERE workspace_id = ${context.workspaceId}
					AND so_line_id = ${line.id}
					AND reason IN ('penjualan', 'retur')
				GROUP BY location_id, batch, expires_on
				HAVING SUM(-qty_delta) > 0
				ORDER BY expires_on DESC NULLS FIRST, location_id DESC NULLS FIRST, batch DESC NULLS FIRST
			`);

			if (explicit) {
				await requireLocation(db, context.workspaceId, entry.locationId);
				const targetLocation = entry.locationId ?? null;
				const targetBatch = entry.batch ?? null;
				const targetExpiry = entry.expiresOn ?? null;
				const matched = shippedBuckets.rows.find(
					(bucket) =>
						bucket.location_id === targetLocation &&
						bucket.batch === targetBatch &&
						bucket.expires_on === targetExpiry
				);
				if (!matched || toMillis(matched.unreturned) < need)
					throw new ActionError(
						'Jumlah retur melebihi barang terkirim pada lokasi dan batch tersebut'
					);

				await db.insert(stockMovements).values({
					workspaceId: context.workspaceId,
					productId: line.productId,
					qtyDelta: fromMillis(need),
					reason: 'retur',
					sourceKey: `proposal:${context.proposalId}:${line.id}:0`,
					soLineId: line.id,
					locationId: targetLocation,
					batch: targetBatch,
					expiresOn: targetExpiry,
					...provenance(context)
				});
			} else {
				let remainingNeed = need;
				const allocations: {
					locationId: string | null;
					batch: string | null;
					expiresOn: string | null;
					amount: number;
				}[] = [];

				for (const bucket of shippedBuckets.rows) {
					if (remainingNeed <= 0) break;
					const unreturned = toMillis(bucket.unreturned);
					if (unreturned <= 0) continue;
					const restore = Math.min(unreturned, remainingNeed);
					allocations.push({
						locationId: bucket.location_id,
						batch: bucket.batch,
						expiresOn: bucket.expires_on,
						amount: restore
					});
					remainingNeed -= restore;
				}
				if (remainingNeed > 0)
					throw new ActionError('Jumlah retur melebihi barang terkirim pada buku stok');

				for (let index = 0; index < allocations.length; index++) {
					const alloc = allocations[index];
					await db.insert(stockMovements).values({
						workspaceId: context.workspaceId,
						productId: line.productId,
						qtyDelta: fromMillis(alloc.amount),
						reason: 'retur',
						sourceKey: `proposal:${context.proposalId}:${line.id}:${index}`,
						soLineId: line.id,
						locationId: alloc.locationId,
						batch: alloc.batch,
						expiresOn: alloc.expiresOn,
						...provenance(context)
					});
				}
			}

			await db
				.update(salesOrderLines)
				.set({ returnedQty: sql`${salesOrderLines.returnedQty} + ${entry.qty}::numeric` })
				.where(
					and(eq(salesOrderLines.workspaceId, context.workspaceId), eq(salesOrderLines.id, line.id))
				);
			returnedDelta.set(line.id, need);
		}

		await db
			.update(products)
			.set({ version: sql`${products.version} + 1`, updatedAt: sql`now()` })
			.where(
				and(eq(products.workspaceId, context.workspaceId), inArray(products.id, sortedProductIds))
			);

		const allReturned = lines.every(
			(line) =>
				toMillis(line.returnedQty) + (returnedDelta.get(line.id) ?? 0) >= toMillis(line.shippedQty)
		);
		const nextStatus: SalesOrderStatus = allReturned ? 'diretur' : order.status;
		await db
			.update(salesOrders)
			.set({
				status: nextStatus,
				version: sql`${salesOrders.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(salesOrders.workspaceId, context.workspaceId), eq(salesOrders.id, params.orderId))
			);

		return {
			entityType: 'sales_order',
			entityId: params.orderId,
			before: { status: order.status },
			after: { status: nextStatus, number: order.number, linesReturned: params.lines.length }
		};
	}
});

async function deductStockFefo(
	db: Database,
	context: ActionContext,
	productId: string,
	soLineId: string,
	needMillis: number,
	sourceKeyPrefix: string
) {
	const buckets = await db.execute<{
		location_id: string | null;
		batch: string | null;
		expires_on: string | null;
		qty: string;
	}>(sql`
		SELECT location_id, batch, expires_on::text AS expires_on, SUM(qty_delta)::text AS qty
		FROM stock_movements
		WHERE workspace_id = ${context.workspaceId}
			AND product_id = ${productId}
		GROUP BY location_id, batch, expires_on
		HAVING SUM(qty_delta) > 0
		ORDER BY expires_on ASC NULLS LAST, location_id ASC NULLS LAST, batch ASC NULLS LAST
	`);
	let remainingNeed = needMillis;
	const allocations: {
		locationId: string | null;
		batch: string | null;
		expiresOn: string | null;
		amount: number;
	}[] = [];

	for (const bucket of buckets.rows) {
		if (remainingNeed <= 0) break;
		const available = toMillis(bucket.qty);
		if (available <= 0) continue;
		const take = Math.min(available, remainingNeed);
		allocations.push({
			locationId: bucket.location_id,
			batch: bucket.batch,
			expiresOn: bucket.expires_on,
			amount: take
		});
		remainingNeed -= take;
	}
	if (remainingNeed > 0) throw new ActionError('Stok produk tidak mencukupi untuk dikirim');

	for (let index = 0; index < allocations.length; index++) {
		const alloc = allocations[index];
		await db.insert(stockMovements).values({
			workspaceId: context.workspaceId,
			productId,
			qtyDelta: `-${fromMillis(alloc.amount)}`,
			reason: 'penjualan',
			sourceKey: `${sourceKeyPrefix}:${index}`,
			soLineId,
			locationId: alloc.locationId,
			batch: alloc.batch,
			expiresOn: alloc.expiresOn,
			...provenance(context)
		});
	}
}

async function loadImportContext(db: Database, workspaceId: string, channel: string) {
	const activeProducts = await db
		.select({ id: products.id, sku: products.sku })
		.from(products)
		.where(and(eq(products.workspaceId, workspaceId), sql`${products.archivedAt} IS NULL`));
	const activeProductIds = new Set(activeProducts.map((p) => p.id));
	const skuToProductId = new Map<string, string>();
	for (const product of activeProducts) {
		if (product.sku) skuToProductId.set(product.sku.trim().toLowerCase(), product.id);
	}

	const existingOrders = await db
		.select({ externalRef: salesOrders.externalRef })
		.from(salesOrders)
		.where(
			and(
				eq(salesOrders.workspaceId, workspaceId),
				eq(salesOrders.channel, channel),
				sql`${salesOrders.externalRef} IS NOT NULL`
			)
		);
	const existingExternalRefs = new Set(
		existingOrders
			.map((row) => row.externalRef?.trim().toLowerCase())
			.filter((ref): ref is string => Boolean(ref))
	);

	return { activeProductIds, skuToProductId, existingExternalRefs };
}

const importRowInput = z
	.object({
		rowNo: z.number().int().min(1).max(MAX_IMPORT_ROWS),
		externalRef: z.string().max(200).nullable().optional(),
		orderedOn: z.string().max(32).nullable().optional(),
		buyerName: z.string().max(200).nullable().optional(),
		buyerPhone: z.string().max(64).nullable().optional(),
		buyerHandle: z.string().max(200).nullable().optional(),
		skuRaw: z.string().max(120).nullable().optional(),
		productNameRaw: z.string().max(200).nullable().optional(),
		productId: z.uuid().nullable().optional(),
		qty: z.string().max(40).nullable().optional(),
		unitPriceIdr: z.number().int().nullable().optional()
	})
	.strict();

const salesImportCreate = define({
	type: 'sales_import.create',
	risk: 'R1',
	userOnly: true,
	schema: z
		.object({
			channel: z.enum(importChannels),
			fileName: text(200),
			fileSha256: z.string().regex(/^[0-9a-f]{64}$/),
			rows: z
				.array(importRowInput)
				.min(1)
				.max(MAX_IMPORT_ROWS)
				.refine((rows) => new Set(rows.map((row) => row.rowNo)).size === rows.length)
		})
		.strict(),
	describe: (params) => ({
		summary: `Buat draf impor ${salesChannelLabels[params.channel]} (${params.fileName}): ${params.rows.length} baris`,
		impacts: ['Menyimpan draf impor untuk ditinjau. Belum membuat pesanan dan belum mengubah stok.']
	}),
	execute: async (db, params, context) => {
		const importContext = await loadImportContext(db, context.workspaceId, params.channel);
		const classified = classifyImportRows(params.rows, importContext);

		const [batch] = await db
			.insert(salesImportBatches)
			.values({
				workspaceId: context.workspaceId,
				channel: params.channel,
				fileName: params.fileName,
				fileSha256: params.fileSha256,
				status: 'draf',
				totalRows: classified.summary.total,
				validRows: classified.summary.valid,
				skippedRows: classified.summary.skipped,
				errorRows: classified.summary.error,
				importedOrders: 0,
				...provenance(context)
			})
			.onConflictDoNothing()
			.returning({ id: salesImportBatches.id });
		if (!batch)
			throw new ActionError(
				'Berkas identik sudah pernah diunggah untuk kanal ini. Batalkan draf lama dulu jika ingin mengunggah ulang.'
			);

		await db.insert(salesImportRows).values(
			classified.rows.map((row) => ({
				workspaceId: context.workspaceId,
				batchId: batch.id,
				rowNo: row.rowNo,
				externalRef: row.externalRef,
				orderedOn: row.orderedOn,
				buyerName: row.buyerName,
				buyerPhone: row.buyerPhone,
				buyerHandle: row.buyerHandle,
				buyerCensored: row.buyerCensored,
				skuRaw: row.skuRaw,
				productNameRaw: row.productNameRaw,
				productId: row.productId,
				qty: row.qty,
				unitPriceIdr: row.unitPriceIdr,
				rowStatus: row.rowStatus,
				errorReason: row.errorReason
			}))
		);

		return {
			entityType: 'sales_import_batch',
			entityId: batch.id,
			before: null,
			after: {
				channel: params.channel,
				fileName: params.fileName,
				status: 'draf',
				...classified.summary
			}
		};
	}
});

const salesImportCancel = define({
	type: 'sales_import.cancel',
	risk: 'R1',
	schema: z.object({ batchId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [batch] = await db
			.select({ fileName: salesImportBatches.fileName })
			.from(salesImportBatches)
			.where(eq(salesImportBatches.id, params.batchId));
		return {
			summary: `Batalkan draf impor ${batch?.fileName ?? 'laporan'}`,
			impacts: ['Menandai draf impor dibatalkan agar berkas bisa diunggah ulang bila perlu.']
		};
	},
	baseTargets: (params) => [{ table: 'sales_import_batches', id: params.batchId }],
	execute: async (db, params, context) => {
		const [batch] = await db
			.select({ id: salesImportBatches.id, status: salesImportBatches.status })
			.from(salesImportBatches)
			.where(
				and(
					eq(salesImportBatches.workspaceId, context.workspaceId),
					eq(salesImportBatches.id, params.batchId)
				)
			)
			.for('update');
		if (!batch) throw new ActionError('Batch impor tidak ditemukan');
		if (batch.status !== 'draf')
			throw new ActionError('Hanya batch berstatus Draf yang bisa dibatalkan');

		await db
			.update(salesImportBatches)
			.set({
				status: 'dibatalkan',
				version: sql`${salesImportBatches.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(salesImportBatches.workspaceId, context.workspaceId),
					eq(salesImportBatches.id, params.batchId)
				)
			);

		return {
			entityType: 'sales_import_batch',
			entityId: params.batchId,
			before: { status: 'draf' },
			after: { status: 'dibatalkan' }
		};
	}
});

const salesImportCommit = define({
	type: 'sales_import.commit',
	risk: 'R2',
	schema: z
		.object({
			batchId: z.uuid(),
			mode: z.enum(importCommitModes).default('menunggu')
		})
		.strict(),
	describe: async (params, db) => {
		const [batch] = await db
			.select({
				fileName: salesImportBatches.fileName,
				validRows: salesImportBatches.validRows
			})
			.from(salesImportBatches)
			.where(eq(salesImportBatches.id, params.batchId));
		return {
			summary: `Komit impor ${batch?.fileName ?? 'laporan'} (${params.mode === 'terkirim_potong_stok' ? 'terkirim & potong stok' : 'pesanan menunggu'})`,
			impacts:
				params.mode === 'terkirim_potong_stok'
					? [
							`Membuat pesanan dari ${batch?.validRows ?? 0} baris siap dengan status Dikirim.`,
							'Memotong stok produk secara otomatis (FEFO) dan membatalkan semua bila stok kurang.'
						]
					: [
							`Membuat pesanan dari ${batch?.validRows ?? 0} baris siap dengan status Menunggu.`,
							'Tidak memotong stok saat komit.'
						]
		};
	},
	resolveBaseTargets: async (params, db) => {
		const targets: BaseTarget[] = [{ table: 'sales_import_batches', id: params.batchId }];
		const [batch] = await db
			.select({ channel: salesImportBatches.channel })
			.from(salesImportBatches)
			.where(eq(salesImportBatches.id, params.batchId));
		if (!batch) return targets;

		const readyRows = await db
			.select({
				externalRef: salesImportRows.externalRef,
				productId: salesImportRows.productId,
				buyerHandle: salesImportRows.buyerHandle,
				buyerCensored: salesImportRows.buyerCensored
			})
			.from(salesImportRows)
			.where(
				and(eq(salesImportRows.batchId, params.batchId), eq(salesImportRows.rowStatus, 'siap'))
			)
			.orderBy(salesImportRows.rowNo);

		if (params.mode === 'terkirim_potong_stok') {
			const productIds = [
				...new Set(readyRows.map((r) => r.productId).filter((id): id is string => Boolean(id)))
			].sort();
			for (const id of productIds) targets.push({ table: 'products', id });
		}

		const groups = new Map<string, { censored: boolean; handle: string | null }>();
		for (const row of readyRows) {
			const key = row.externalRef?.trim().toLowerCase();
			if (!key) continue;
			const state = groups.get(key) ?? { censored: false, handle: null };
			if (row.buyerCensored) state.censored = true;
			if (!state.handle && row.buyerHandle) state.handle = row.buyerHandle;
			groups.set(key, state);
		}
		const handles = [
			...new Set(
				[...groups.values()]
					.filter((g) => !g.censored && g.handle)
					.map((g) => normalizeChannelHandle(g.handle!))
					.filter(Boolean)
			)
		];

		if (handles.length > 0) {
			const matched = await db
				.select({
					id: contactIdentities.id,
					contactId: contactIdentities.contactId
				})
				.from(contactIdentities)
				.innerJoin(
					contacts,
					and(
						eq(contacts.workspaceId, contactIdentities.workspaceId),
						eq(contacts.id, contactIdentities.contactId),
						sql`${contacts.archivedAt} IS NULL`
					)
				)
				.where(
					and(
						eq(contactIdentities.channel, batch.channel),
						eq(contactIdentities.verified, true),
						inArray(sql`lower(${contactIdentities.handle})`, handles)
					)
				);
			const identityIds = [...new Set(matched.map((m) => m.id))].sort();
			const contactIds = [...new Set(matched.map((m) => m.contactId))].sort();
			for (const id of identityIds) targets.push({ table: 'contact_identities', id });
			for (const id of contactIds) targets.push({ table: 'contacts', id });
		}

		return targets;
	},
	execute: async (db, params, context) => {
		const [batch] = await db
			.select({
				id: salesImportBatches.id,
				channel: salesImportBatches.channel,
				status: salesImportBatches.status
			})
			.from(salesImportBatches)
			.where(
				and(
					eq(salesImportBatches.workspaceId, context.workspaceId),
					eq(salesImportBatches.id, params.batchId)
				)
			)
			.for('update');
		if (!batch) throw new ActionError('Batch impor tidak ditemukan');
		if (batch.status !== 'draf')
			throw new ActionError('Batch impor sudah diproses atau dibatalkan');

		const storedRows = await db
			.select()
			.from(salesImportRows)
			.where(
				and(
					eq(salesImportRows.workspaceId, context.workspaceId),
					eq(salesImportRows.batchId, params.batchId)
				)
			)
			.orderBy(salesImportRows.rowNo)
			.for('update');

		const importContext = await loadImportContext(db, context.workspaceId, batch.channel);
		const classified = classifyImportRows(
			storedRows.map((r) => ({
				rowNo: r.rowNo,
				externalRef: r.externalRef,
				orderedOn: r.orderedOn,
				buyerName: r.buyerName,
				buyerPhone: r.buyerPhone,
				buyerHandle: r.buyerHandle,
				skuRaw: r.skuRaw,
				productNameRaw: r.productNameRaw,
				productId: r.productId,
				qty: r.qty,
				unitPriceIdr: r.unitPriceIdr
			})),
			importContext
		);

		const rowByNo = new Map(storedRows.map((r) => [r.rowNo, r]));
		const finalStatusByNo = new Map<
			number,
			{ rowStatus: 'siap' | 'duplikat' | 'galat' | 'diimpor'; errorReason: string | null }
		>(
			classified.rows.map((r) => [r.rowNo, { rowStatus: r.rowStatus, errorReason: r.errorReason }])
		);

		const affectedProductIds = new Set<string>();
		if (params.mode === 'terkirim_potong_stok') {
			for (const group of classified.groups) {
				for (const line of group.lines) affectedProductIds.add(line.productId);
			}
			const sortedProductIds = [...affectedProductIds].sort();
			if (sortedProductIds.length > 0) {
				const locked = await db
					.select({ id: products.id, archivedAt: products.archivedAt })
					.from(products)
					.where(
						and(
							eq(products.workspaceId, context.workspaceId),
							inArray(products.id, sortedProductIds)
						)
					)
					.orderBy(products.id)
					.for('update');
				if (locked.length !== sortedProductIds.length || locked.some((p) => p.archivedAt))
					throw new ActionError('Ada produk pada impor yang tidak ditemukan atau sudah diarsipkan');
			}
		}

		await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`so:${context.workspaceId}`}))`);
		const nextRes = await db.execute<{ seq: number }>(sql`
			SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM sales_orders WHERE workspace_id = ${context.workspaceId}
		`);
		let nextSeq = Number(nextRes.rows[0].seq);
		let importedOrders = 0;
		const orderStatus = params.mode === 'terkirim_potong_stok' ? 'dikirim' : 'menunggu';
		const prov = provenance(context);

		const verifiedIdentities = await db
			.select({
				handle: contactIdentities.handle,
				contactId: contactIdentities.contactId
			})
			.from(contactIdentities)
			.innerJoin(
				contacts,
				and(
					eq(contacts.workspaceId, contactIdentities.workspaceId),
					eq(contacts.id, contactIdentities.contactId),
					sql`${contacts.archivedAt} IS NULL`
				)
			)
			.where(
				and(
					eq(contactIdentities.workspaceId, context.workspaceId),
					eq(contactIdentities.channel, batch.channel),
					eq(contactIdentities.verified, true)
				)
			);
		const identityToContactId = new Map(
			verifiedIdentities.map((row) => [normalizeChannelHandle(row.handle), row.contactId])
		);

		for (const group of classified.groups) {
			const totalIdr = await orderTotal(db, group.lines);
			const orderNumber = `SO-${String(nextSeq).padStart(4, '0')}`;
			const matchedContactId =
				!group.buyerCensored && group.buyerHandle
					? (identityToContactId.get(normalizeChannelHandle(group.buyerHandle)) ?? null)
					: null;
			const inserted = await db.execute<{ id: string }>(sql`
				INSERT INTO sales_orders (
					workspace_id, seq, number, channel, external_ref, contact_id,
					buyer_name, buyer_phone, buyer_handle, buyer_censored,
					status, total_idr, ordered_on, import_batch_id,
					created_by_type, created_by_id, created_by_proposal_id
				) VALUES (
					${context.workspaceId},
					${nextSeq},
					${orderNumber},
					${batch.channel},
					${group.externalRef},
					${matchedContactId},
					${group.buyerName},
					${group.buyerPhone},
					${group.buyerHandle},
					${group.buyerCensored},
					${orderStatus},
					${totalIdr},
					COALESCE(${group.orderedOn}::date, CURRENT_DATE),
					${batch.id},
					${prov.createdByType},
					${prov.createdById},
					${prov.createdByProposalId}
				)
				ON CONFLICT (workspace_id, channel, lower(external_ref))
				WHERE external_ref IS NOT NULL
				DO NOTHING
				RETURNING id
			`);

			if (!inserted.rows[0]) {
				for (const rowNo of group.rowNos) {
					finalStatusByNo.set(rowNo, { rowStatus: 'duplikat', errorReason: 'Pesanan sudah ada' });
				}
				continue;
			}

			const orderId = inserted.rows[0].id;
			nextSeq += 1;
			importedOrders += 1;

			for (const line of group.lines) {
				const [soLine] = await db
					.insert(salesOrderLines)
					.values({
						workspaceId: context.workspaceId,
						orderId,
						productId: line.productId,
						qty: line.qty,
						unitPriceIdr: line.unitPriceIdr,
						shippedQty: params.mode === 'terkirim_potong_stok' ? line.qty : '0'
					})
					.returning({ id: salesOrderLines.id });

				if (params.mode === 'terkirim_potong_stok') {
					await deductStockFefo(
						db,
						context,
						line.productId,
						soLine.id,
						toMillis(line.qty),
						`import:${batch.id}:${soLine.id}`
					);
				}
			}

			for (const rowNo of group.rowNos) {
				finalStatusByNo.set(rowNo, { rowStatus: 'diimpor', errorReason: null });
			}
		}

		for (const [rowNo, finalState] of finalStatusByNo) {
			const original = rowByNo.get(rowNo)!;
			if (
				original.rowStatus !== finalState.rowStatus ||
				original.errorReason !== finalState.errorReason
			) {
				await db
					.update(salesImportRows)
					.set({ rowStatus: finalState.rowStatus, errorReason: finalState.errorReason })
					.where(
						and(
							eq(salesImportRows.workspaceId, context.workspaceId),
							eq(salesImportRows.id, original.id)
						)
					);
			}
		}

		if (
			params.mode === 'terkirim_potong_stok' &&
			importedOrders > 0 &&
			affectedProductIds.size > 0
		) {
			await db
				.update(products)
				.set({ version: sql`${products.version} + 1`, updatedAt: sql`now()` })
				.where(
					and(
						eq(products.workspaceId, context.workspaceId),
						inArray(products.id, [...affectedProductIds])
					)
				);
		}

		const statuses = [...finalStatusByNo.values()];
		const validRows = statuses.filter((s) => s.rowStatus === 'diimpor').length;
		const skippedRows = statuses.filter((s) => s.rowStatus === 'duplikat').length;
		const errorRows = statuses.filter((s) => s.rowStatus === 'galat').length;

		await db
			.update(salesImportBatches)
			.set({
				status: 'selesai',
				commitMode: params.mode,
				validRows,
				skippedRows,
				errorRows,
				importedOrders,
				version: sql`${salesImportBatches.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(salesImportBatches.workspaceId, context.workspaceId),
					eq(salesImportBatches.id, params.batchId)
				)
			);

		return {
			entityType: 'sales_import_batch',
			entityId: params.batchId,
			before: { status: 'draf' },
			after: {
				status: 'selesai',
				mode: params.mode,
				importedOrders,
				validRows,
				skippedRows,
				errorRows
			}
		};
	}
});

const contactIdentityLink = define({
	type: 'contact_identity.link',
	risk: 'R1',
	schema: z
		.object({
			contactId: z.uuid(),
			channel: z.enum(salesChannels),
			handle: text(120)
		})
		.strict(),
	describe: async (params, db) => {
		const [contact] = await db
			.select({ name: contacts.name })
			.from(contacts)
			.where(eq(contacts.id, params.contactId));
		return {
			summary: `Tautkan identitas ${salesChannelLabels[params.channel]} (${maskTail(normalizeChannelHandle(params.handle))}) ke ${contact?.name ?? 'kontak'}`,
			impacts: ['Impor laporan berikutnya dengan handle ini akan otomatis tertaut ke kontak.']
		};
	},
	baseTargets: (params) => [{ table: 'contacts', id: params.contactId }],
	execute: async (db, params, context) => {
		const handle = normalizeChannelHandle(params.handle);
		if (!handle || handle.length > 120) throw new ActionError('Handle kanal wajib diisi');
		if (hasCensoredBuyer({ buyerHandle: handle }))
			throw new ActionError('Handle tersensor tidak boleh ditautkan ke kontak');

		const [contact] = await db
			.select({ id: contacts.id, archivedAt: contacts.archivedAt })
			.from(contacts)
			.where(and(eq(contacts.workspaceId, context.workspaceId), eq(contacts.id, params.contactId)))
			.for('update');
		if (!contact || contact.archivedAt)
			throw new ActionError('Kontak tidak ditemukan atau sudah diarsipkan');

		const prov = provenance(context);
		const inserted = await db.execute<{ id: string }>(sql`
			INSERT INTO contact_identities (
				workspace_id, contact_id, channel, handle, verified,
				created_by_type, created_by_id, created_by_proposal_id
			) VALUES (
				${context.workspaceId},
				${params.contactId},
				${params.channel},
				${handle},
				true,
				${prov.createdByType},
				${prov.createdById},
				${prov.createdByProposalId}
			)
			ON CONFLICT (workspace_id, channel, lower(handle))
			DO NOTHING
			RETURNING id
		`);
		const row = inserted.rows[0];
		if (!row) throw new ActionError('Handle pada kanal ini sudah ditautkan ke kontak lain');

		return {
			entityType: 'contact_identity',
			entityId: row.id,
			before: null,
			after: {
				contactId: params.contactId,
				channel: params.channel,
				handle,
				verified: true
			}
		};
	}
});

const contactIdentityUnlink = define({
	type: 'contact_identity.unlink',
	risk: 'R1',
	schema: z.object({ identityId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [row] = await db
			.select({ channel: contactIdentities.channel, handle: contactIdentities.handle })
			.from(contactIdentities)
			.where(eq(contactIdentities.id, params.identityId));
		const channelLabel = row
			? (salesChannelLabels[row.channel as keyof typeof salesChannelLabels] ?? row.channel)
			: '';
		return {
			summary: `Lepas tautan identitas ${row ? `${channelLabel} (${maskTail(row.handle)})` : 'kanal'}`,
			impacts: ['Impor laporan berikutnya tidak lagi menautkan handle ini ke kontak tersebut.']
		};
	},
	baseTargets: (params) => [{ table: 'contact_identities', id: params.identityId }],
	execute: async (db, params, context) => {
		const [existing] = await db
			.select({
				id: contactIdentities.id,
				contactId: contactIdentities.contactId,
				channel: contactIdentities.channel,
				handle: contactIdentities.handle
			})
			.from(contactIdentities)
			.where(
				and(
					eq(contactIdentities.workspaceId, context.workspaceId),
					eq(contactIdentities.id, params.identityId)
				)
			)
			.for('update');
		if (!existing) throw new ActionError('Identitas kanal tidak ditemukan');

		await db
			.delete(contactIdentities)
			.where(
				and(
					eq(contactIdentities.workspaceId, context.workspaceId),
					eq(contactIdentities.id, params.identityId)
				)
			);

		return {
			entityType: 'contact_identity',
			entityId: params.identityId,
			before: {
				contactId: existing.contactId,
				channel: existing.channel,
				handle: existing.handle
			},
			after: null
		};
	}
});

const cashAmountIdr = z.number().int().min(1).max(1_000_000_000_000);

async function bumpCashAccountVersion(db: Database, workspaceId: string, accountId: string) {
	await db
		.update(cashAccounts)
		.set({ version: sql`${cashAccounts.version} + 1`, updatedAt: sql`now()` })
		.where(and(eq(cashAccounts.workspaceId, workspaceId), eq(cashAccounts.id, accountId)));
}

async function nextCashSequence(db: Database, workspaceId: string) {
	await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`kas:${workspaceId}`}))`);
	const next = await db.execute<{ seq: number }>(sql`
		SELECT COALESCE(MAX(seq), 0) + 1 AS seq FROM cash_transactions WHERE workspace_id = ${workspaceId}
	`);
	const seq = Number(next.rows[0].seq);
	return { seq, number: `KAS-${String(seq).padStart(4, '0')}` };
}

async function insertCashEntry(
	db: Database,
	context: ActionContext,
	params: {
		accountId: string;
		direction: 'masuk' | 'keluar';
		trxKind: string;
		categoryId?: string;
		amountIdr: number;
		trxDate?: string;
		externalRef?: string;
		description: string;
		status: 'draf' | 'terbit';
		salesOrderId?: string;
		purchaseOrderId?: string;
	}
) {
	const [account] = await db
		.select({ id: cashAccounts.id, archivedAt: cashAccounts.archivedAt })
		.from(cashAccounts)
		.where(
			and(eq(cashAccounts.workspaceId, context.workspaceId), eq(cashAccounts.id, params.accountId))
		)
		.for('update');
	if (!account || account.archivedAt)
		throw new ActionError('Rekening kas tidak ditemukan atau sudah diarsipkan');

	if (params.categoryId) {
		const [cat] = await db
			.select({
				id: cashCategories.id,
				kind: cashCategories.kind,
				archivedAt: cashCategories.archivedAt
			})
			.from(cashCategories)
			.where(
				and(
					eq(cashCategories.workspaceId, context.workspaceId),
					eq(cashCategories.id, params.categoryId)
				)
			)
			.for('update');
		if (!cat || cat.archivedAt)
			throw new ActionError('Kategori tidak ditemukan atau sudah diarsipkan');
		if (cat.kind !== params.direction)
			throw new ActionError('Jenis kategori tidak sesuai dengan arah transaksi');
	}

	if (params.salesOrderId) {
		if (params.direction !== 'masuk')
			throw new ActionError('Pesanan penjualan hanya dapat ditautkan ke uang masuk');
		const [order] = await db
			.select({ id: salesOrders.id })
			.from(salesOrders)
			.where(
				and(
					eq(salesOrders.workspaceId, context.workspaceId),
					eq(salesOrders.id, params.salesOrderId)
				)
			);
		if (!order) throw new ActionError('Pesanan penjualan tidak ditemukan');
	}

	if (params.purchaseOrderId) {
		if (params.direction !== 'keluar')
			throw new ActionError('Pesanan pembelian hanya dapat ditautkan ke uang keluar');
		const [po] = await db
			.select({ id: purchaseOrders.id })
			.from(purchaseOrders)
			.where(
				and(
					eq(purchaseOrders.workspaceId, context.workspaceId),
					eq(purchaseOrders.id, params.purchaseOrderId)
				)
			);
		if (!po) throw new ActionError('Pesanan pembelian tidak ditemukan');
	}

	const { seq, number } = await nextCashSequence(db, context.workspaceId);
	const prov = provenance(context);
	const inserted = await db.execute<{ id: string; number: string }>(sql`
		INSERT INTO cash_transactions (
			workspace_id, seq, number, account_id, category_id, direction, trx_kind,
			amount_idr, trx_date, external_ref, description, status,
			sales_order_id, purchase_order_id,
			created_by_type, created_by_id, created_by_proposal_id
		) VALUES (
			${context.workspaceId},
			${seq},
			${number},
			${params.accountId},
			${params.categoryId ?? null},
			${params.direction},
			${params.trxKind},
			${params.amountIdr},
			COALESCE(${params.trxDate ?? null}::date, CURRENT_DATE),
			${params.externalRef ?? null},
			${params.description},
			${params.status},
			${params.salesOrderId ?? null},
			${params.purchaseOrderId ?? null},
			${prov.createdByType},
			${prov.createdById},
			${prov.createdByProposalId}
		)
		RETURNING id, number
	`);
	await bumpCashAccountVersion(db, context.workspaceId, params.accountId);
	const row = inserted.rows[0];
	return {
		entityType: 'cash_transaction',
		entityId: row.id,
		before: null,
		after: {
			number: row.number,
			accountId: params.accountId,
			direction: params.direction,
			trxKind: params.trxKind,
			amountIdr: params.amountIdr,
			status: params.status
		}
	};
}

const cashAccountCreate = define({
	type: 'cash_account.create',
	risk: 'R1',
	schema: z
		.object({
			name: text(80),
			accountType: z.enum(cashAccountTypes),
			accountNumberLast4: z
				.string()
				.trim()
				.regex(/^[0-9A-Za-z]{2,8}$/)
				.optional(),
			openingBalanceIdr: priceIdr.default(0)
		})
		.strict(),
	describe: (params) => ({
		summary: `Buat rekening ${cashAccountTypeLabels[params.accountType]} "${params.name}"`,
		impacts: [
			`Menambahkan rekening dengan saldo awal ${rupiah(params.openingBalanceIdr)}.`,
			'Dapat diarsipkan bila belum dipakai rekonsiliasi aktif.'
		]
	}),
	execute: async (db, params, context) => {
		const prov = provenance(context);
		const inserted = await db.execute<{ id: string }>(sql`
			INSERT INTO cash_accounts (
				workspace_id, name, account_type, account_number_last4, opening_balance_idr,
				created_by_type, created_by_id, created_by_proposal_id
			) VALUES (
				${context.workspaceId},
				${params.name},
				${params.accountType},
				${params.accountNumberLast4 ?? null},
				${params.openingBalanceIdr},
				${prov.createdByType},
				${prov.createdById},
				${prov.createdByProposalId}
			)
			ON CONFLICT (workspace_id, lower(btrim(name)))
			WHERE archived_at IS NULL
			DO NOTHING
			RETURNING id
		`);
		const row = inserted.rows[0];
		if (!row) throw new ActionError('Nama rekening aktif sudah digunakan');
		return {
			entityType: 'cash_account',
			entityId: row.id,
			before: null,
			after: {
				name: params.name,
				accountType: params.accountType,
				openingBalanceIdr: params.openingBalanceIdr
			}
		};
	}
});

const cashAccountArchive = define({
	type: 'cash_account.archive',
	risk: 'R1',
	schema: z.object({ accountId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [acc] = await db
			.select({ name: cashAccounts.name })
			.from(cashAccounts)
			.where(eq(cashAccounts.id, params.accountId));
		return {
			summary: `Arsipkan rekening "${acc?.name ?? 'rekening'}"`,
			impacts: ['Rekening tidak menerima transaksi baru, histori lama tetap tersimpan.']
		};
	},
	baseTargets: (params) => [{ table: 'cash_accounts', id: params.accountId }],
	execute: async (db, params, context) => {
		const [existing] = await db
			.select({ id: cashAccounts.id, name: cashAccounts.name, archivedAt: cashAccounts.archivedAt })
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, params.accountId)
				)
			)
			.for('update');
		if (!existing || existing.archivedAt)
			throw new ActionError('Rekening kas tidak ditemukan atau sudah diarsipkan');
		const [openRec] = await db
			.select({ id: cashReconciliations.id })
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.accountId, params.accountId),
					eq(cashReconciliations.status, 'draf')
				)
			);
		if (openRec) throw new ActionError('Rekening memiliki draf rekonsiliasi aktif');
		await db
			.update(cashAccounts)
			.set({
				archivedAt: sql`now()`,
				version: sql`${cashAccounts.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, params.accountId)
				)
			);
		return {
			entityType: 'cash_account',
			entityId: params.accountId,
			before: { name: existing.name, archivedAt: null },
			after: { name: existing.name, archivedAt: true }
		};
	}
});

const cashCategoryCreate = define({
	type: 'cash_category.create',
	risk: 'R1',
	schema: z
		.object({
			name: text(60),
			kind: z.enum(cashCategoryKinds)
		})
		.strict(),
	describe: (params) => ({
		summary: `Tambah kategori ${cashCategoryKindLabels[params.kind]} "${params.name}"`,
		impacts: ['Menambah pilihan kategori pengelompokan kas.']
	}),
	execute: async (db, params, context) => {
		const prov = provenance(context);
		const inserted = await db.execute<{ id: string }>(sql`
			INSERT INTO cash_categories (
				workspace_id, name, kind,
				created_by_type, created_by_id, created_by_proposal_id
			) VALUES (
				${context.workspaceId},
				${params.name},
				${params.kind},
				${prov.createdByType},
				${prov.createdById},
				${prov.createdByProposalId}
			)
			ON CONFLICT (workspace_id, kind, lower(btrim(name)))
			WHERE archived_at IS NULL
			DO NOTHING
			RETURNING id
		`);
		const row = inserted.rows[0];
		if (!row) throw new ActionError('Kategori dengan nama tersebut sudah ada');
		return {
			entityType: 'cash_category',
			entityId: row.id,
			before: null,
			after: { name: params.name, kind: params.kind }
		};
	}
});

const cashCategoryArchive = define({
	type: 'cash_category.archive',
	risk: 'R1',
	schema: z.object({ categoryId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [cat] = await db
			.select({ name: cashCategories.name })
			.from(cashCategories)
			.where(eq(cashCategories.id, params.categoryId));
		return {
			summary: `Arsipkan kategori "${cat?.name ?? 'kategori'}"`,
			impacts: ['Kategori disembunyikan dari pilihan baru, histori transaksi tetap utuh.']
		};
	},
	baseTargets: (params) => [{ table: 'cash_categories', id: params.categoryId }],
	execute: async (db, params, context) => {
		const [existing] = await db
			.select({
				id: cashCategories.id,
				name: cashCategories.name,
				archivedAt: cashCategories.archivedAt
			})
			.from(cashCategories)
			.where(
				and(
					eq(cashCategories.workspaceId, context.workspaceId),
					eq(cashCategories.id, params.categoryId)
				)
			)
			.for('update');
		if (!existing || existing.archivedAt)
			throw new ActionError('Kategori tidak ditemukan atau sudah diarsipkan');
		await db
			.update(cashCategories)
			.set({
				archivedAt: sql`now()`,
				version: sql`${cashCategories.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashCategories.workspaceId, context.workspaceId),
					eq(cashCategories.id, params.categoryId)
				)
			);
		return {
			entityType: 'cash_category',
			entityId: params.categoryId,
			before: { name: existing.name, archivedAt: null },
			after: { name: existing.name, archivedAt: true }
		};
	}
});

const cashTransactionCreateDraft = define({
	type: 'cash_transaction.create_draft',
	risk: 'R1',
	schema: z
		.object({
			accountId: z.uuid(),
			direction: z.enum(['masuk', 'keluar']),
			amountIdr: cashAmountIdr,
			trxDate: z.iso.date().optional(),
			externalRef: optionalText(120),
			description: text(300)
		})
		.strict(),
	describe: async (params, db) => {
		const [acc] = await db
			.select({ name: cashAccounts.name })
			.from(cashAccounts)
			.where(eq(cashAccounts.id, params.accountId));
		return {
			summary: `Siapkan draf ${params.direction === 'masuk' ? 'uang masuk' : 'uang keluar'} ${rupiah(params.amountIdr)} (${acc?.name ?? 'rekening'})`,
			impacts: [
				'Masuk ke tab Belum dikategorikan. Saldo belum berubah sampai dikategorikan atau dicocokkan.'
			]
		};
	},
	baseTargets: (params) => [{ table: 'cash_accounts', id: params.accountId }],
	execute: async (db, params, context) =>
		insertCashEntry(db, context, {
			accountId: params.accountId,
			direction: params.direction,
			trxKind: params.direction === 'masuk' ? 'pendapatan_lain' : 'beban_lain',
			amountIdr: params.amountIdr,
			trxDate: params.trxDate,
			externalRef: params.externalRef,
			description: params.description,
			status: 'draf'
		})
});

const cashTransactionRecordIn = define({
	type: 'cash_transaction.record_in',
	risk: 'R2',
	schema: z
		.object({
			accountId: z.uuid(),
			trxKind: z.enum(cashInKinds).default('pendapatan_lain'),
			categoryId: z.uuid().optional(),
			amountIdr: cashAmountIdr,
			trxDate: z.iso.date().optional(),
			externalRef: optionalText(120),
			description: text(300),
			salesOrderId: z.uuid().optional()
		})
		.strict(),
	describe: async (params, db) => {
		const [acc] = await db
			.select({ name: cashAccounts.name })
			.from(cashAccounts)
			.where(eq(cashAccounts.id, params.accountId));
		return {
			summary: `Catat uang masuk ${rupiah(params.amountIdr)} ke ${acc?.name ?? 'rekening'} (${cashTransactionKindLabels[params.trxKind]})`,
			impacts: ['Menerbitkan transaksi dan menambah saldo rekening di buku kas.']
		};
	},
	baseTargets: (params) => [
		{ table: 'cash_accounts', id: params.accountId },
		...(params.categoryId ? [{ table: 'cash_categories' as const, id: params.categoryId }] : [])
	],
	execute: async (db, params, context) =>
		insertCashEntry(db, context, {
			accountId: params.accountId,
			direction: 'masuk',
			trxKind: params.trxKind,
			categoryId: params.categoryId,
			amountIdr: params.amountIdr,
			trxDate: params.trxDate,
			externalRef: params.externalRef,
			description: params.description,
			status: 'terbit',
			salesOrderId: params.salesOrderId
		})
});

const cashTransactionRecordOut = define({
	type: 'cash_transaction.record_out',
	risk: 'R2',
	schema: z
		.object({
			accountId: z.uuid(),
			trxKind: z.enum(cashOutKinds).default('beban_lain'),
			categoryId: z.uuid().optional(),
			amountIdr: cashAmountIdr,
			trxDate: z.iso.date().optional(),
			externalRef: optionalText(120),
			description: text(300),
			purchaseOrderId: z.uuid().optional()
		})
		.strict(),
	describe: async (params, db) => {
		const [acc] = await db
			.select({ name: cashAccounts.name })
			.from(cashAccounts)
			.where(eq(cashAccounts.id, params.accountId));
		return {
			summary: `Catat uang keluar ${rupiah(params.amountIdr)} dari ${acc?.name ?? 'rekening'} (${cashTransactionKindLabels[params.trxKind]})`,
			impacts: ['Menerbitkan transaksi dan mengurangi saldo rekening di buku kas.']
		};
	},
	baseTargets: (params) => [
		{ table: 'cash_accounts', id: params.accountId },
		...(params.categoryId ? [{ table: 'cash_categories' as const, id: params.categoryId }] : [])
	],
	execute: async (db, params, context) =>
		insertCashEntry(db, context, {
			accountId: params.accountId,
			direction: 'keluar',
			trxKind: params.trxKind,
			categoryId: params.categoryId,
			amountIdr: params.amountIdr,
			trxDate: params.trxDate,
			externalRef: params.externalRef,
			description: params.description,
			status: 'terbit',
			purchaseOrderId: params.purchaseOrderId
		})
});

const cashTransactionCategorize = define({
	type: 'cash_transaction.categorize',
	risk: 'R2',
	schema: z
		.object({
			transactionId: z.uuid(),
			categoryId: z.uuid(),
			trxKind: z.enum([...cashInKinds, ...cashOutKinds]).optional(),
			salesOrderId: z.uuid().optional(),
			purchaseOrderId: z.uuid().optional()
		})
		.strict(),
	describe: async (params, db) => {
		const [trx] = await db
			.select({ number: cashTransactions.number, amountIdr: cashTransactions.amountIdr })
			.from(cashTransactions)
			.where(eq(cashTransactions.id, params.transactionId));
		const [cat] = await db
			.select({ name: cashCategories.name })
			.from(cashCategories)
			.where(eq(cashCategories.id, params.categoryId));
		return {
			summary: `Kategorikan ${trx?.number ?? 'transaksi'} (${trx ? rupiah(trx.amountIdr) : ''}) ke "${cat?.name ?? 'kategori'}"`,
			impacts: ['Mengubah status Draf menjadi Terbit dan memperbarui saldo rekening.']
		};
	},
	resolveBaseTargets: async (params, db) => {
		const [trx] = await db
			.select({ accountId: cashTransactions.accountId })
			.from(cashTransactions)
			.where(eq(cashTransactions.id, params.transactionId));
		return [
			...(trx ? [{ table: 'cash_accounts' as const, id: trx.accountId }] : []),
			{ table: 'cash_transactions' as const, id: params.transactionId },
			{ table: 'cash_categories' as const, id: params.categoryId }
		];
	},
	execute: async (db, params, context) => {
		const [meta] = await db
			.select({ accountId: cashTransactions.accountId })
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.id, params.transactionId)
				)
			);
		if (!meta) throw new ActionError('Transaksi kas tidak ditemukan');

		await db
			.select({ id: cashAccounts.id })
			.from(cashAccounts)
			.where(
				and(eq(cashAccounts.workspaceId, context.workspaceId), eq(cashAccounts.id, meta.accountId))
			)
			.for('update');

		const [trx] = await db
			.select()
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.id, params.transactionId)
				)
			)
			.for('update');
		if (!trx) throw new ActionError('Transaksi kas tidak ditemukan');
		if (trx.status !== 'draf')
			throw new ActionError('Hanya transaksi Belum dikategorikan yang bisa diterbitkan');

		const [cat] = await db
			.select()
			.from(cashCategories)
			.where(
				and(
					eq(cashCategories.workspaceId, context.workspaceId),
					eq(cashCategories.id, params.categoryId)
				)
			)
			.for('update');
		if (!cat || cat.archivedAt)
			throw new ActionError('Kategori tidak ditemukan atau sudah diarsipkan');
		if (cat.kind !== trx.direction)
			throw new ActionError('Jenis kategori tidak sesuai dengan arah transaksi');

		if (params.trxKind) {
			const validKinds =
				trx.direction === 'masuk'
					? (cashInKinds as readonly string[])
					: (cashOutKinds as readonly string[]);
			if (!validKinds.includes(params.trxKind))
				throw new ActionError('Jenis transaksi tidak sesuai dengan arah masuk/keluar');
		}

		if (params.salesOrderId) {
			if (trx.direction !== 'masuk')
				throw new ActionError('Pesanan penjualan hanya untuk uang masuk');
			const [so] = await db
				.select({ id: salesOrders.id })
				.from(salesOrders)
				.where(
					and(
						eq(salesOrders.workspaceId, context.workspaceId),
						eq(salesOrders.id, params.salesOrderId)
					)
				);
			if (!so) throw new ActionError('Pesanan penjualan tidak ditemukan');
		}
		if (params.purchaseOrderId) {
			if (trx.direction !== 'keluar')
				throw new ActionError('Pesanan pembelian hanya untuk uang keluar');
			const [po] = await db
				.select({ id: purchaseOrders.id })
				.from(purchaseOrders)
				.where(
					and(
						eq(purchaseOrders.workspaceId, context.workspaceId),
						eq(purchaseOrders.id, params.purchaseOrderId)
					)
				);
			if (!po) throw new ActionError('Pesanan pembelian tidak ditemukan');
		}

		await db
			.update(cashTransactions)
			.set({
				categoryId: params.categoryId,
				trxKind: params.trxKind ?? trx.trxKind,
				salesOrderId: params.salesOrderId ?? trx.salesOrderId,
				purchaseOrderId: params.purchaseOrderId ?? trx.purchaseOrderId,
				status: 'terbit',
				version: sql`${cashTransactions.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.id, params.transactionId)
				)
			);
		await bumpCashAccountVersion(db, context.workspaceId, trx.accountId);

		return {
			entityType: 'cash_transaction',
			entityId: trx.id,
			before: { status: trx.status, categoryId: trx.categoryId },
			after: { status: 'terbit', categoryId: params.categoryId, number: trx.number }
		};
	}
});

const cashTransactionMatch = define({
	type: 'cash_transaction.match',
	risk: 'R2',
	schema: z
		.object({
			draftTransactionId: z.uuid(),
			targetTransactionId: z.uuid()
		})
		.strict()
		.refine((value) => value.draftTransactionId !== value.targetTransactionId, {
			path: ['targetTransactionId']
		}),
	describe: async (params, db) => {
		const [draft] = await db
			.select({ number: cashTransactions.number, amountIdr: cashTransactions.amountIdr })
			.from(cashTransactions)
			.where(eq(cashTransactions.id, params.draftTransactionId));
		const [target] = await db
			.select({ number: cashTransactions.number })
			.from(cashTransactions)
			.where(eq(cashTransactions.id, params.targetTransactionId));
		return {
			summary: `Cocokkan draf ${draft?.number ?? ''} dengan ${target?.number ?? ''} (${draft ? rupiah(draft.amountIdr) : ''})`,
			impacts: ['Menandai draf sebagai Dicocokkan agar nominal tidak terhitung ganda pada saldo.']
		};
	},
	resolveBaseTargets: async (params, db) => {
		const rows = await db
			.select({ id: cashTransactions.id, accountId: cashTransactions.accountId })
			.from(cashTransactions)
			.where(inArray(cashTransactions.id, [params.draftTransactionId, params.targetTransactionId]));
		const accountTargets = [...new Set(rows.map((r) => r.accountId))]
			.sort()
			.map((id) => ({ table: 'cash_accounts' as const, id }));
		const trxTargets = [params.draftTransactionId, params.targetTransactionId]
			.sort()
			.map((id) => ({ table: 'cash_transactions' as const, id }));
		return [...accountTargets, ...trxTargets];
	},
	execute: async (db, params, context) => {
		const preview = await db
			.select({ id: cashTransactions.id, accountId: cashTransactions.accountId })
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					inArray(cashTransactions.id, [params.draftTransactionId, params.targetTransactionId])
				)
			);
		for (const accountId of [...new Set(preview.map((r) => r.accountId))].sort()) {
			await db
				.select({ id: cashAccounts.id })
				.from(cashAccounts)
				.where(
					and(eq(cashAccounts.workspaceId, context.workspaceId), eq(cashAccounts.id, accountId))
				)
				.for('update');
		}

		const sortedIds = [params.draftTransactionId, params.targetTransactionId].sort();
		const locked = await db
			.select()
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					inArray(cashTransactions.id, sortedIds)
				)
			)
			.orderBy(cashTransactions.id)
			.for('update');
		const draft = locked.find((r) => r.id === params.draftTransactionId);
		const target = locked.find((r) => r.id === params.targetTransactionId);
		if (!draft || !target) throw new ActionError('Transaksi kas tidak ditemukan');
		if (draft.status !== 'draf')
			throw new ActionError('Hanya transaksi berstatus Draf yang bisa dicocokkan');
		if (target.status !== 'terbit')
			throw new ActionError('Transaksi tujuan pencocokan harus berstatus Terbit');
		if (draft.accountId !== target.accountId)
			throw new ActionError('Pencocokan harus berada pada rekening yang sama');
		if (draft.direction !== target.direction)
			throw new ActionError('Arah masuk/keluar transaksi tidak sama');
		if (draft.amountIdr !== target.amountIdr)
			throw new ActionError('Nominal transaksi tidak sama dengan transaksi tujuan');

		await db
			.update(cashTransactions)
			.set({
				status: 'dicocokkan',
				matchedTransactionId: target.id,
				version: sql`${cashTransactions.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.id, draft.id)
				)
			);
		await bumpCashAccountVersion(db, context.workspaceId, draft.accountId);

		return {
			entityType: 'cash_transaction',
			entityId: draft.id,
			before: { status: draft.status, matchedTransactionId: null },
			after: { status: 'dicocokkan', matchedTransactionId: target.id, number: draft.number }
		};
	}
});

const cashTransactionVoid = define({
	type: 'cash_transaction.void',
	risk: 'R2',
	schema: z.object({ transactionId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [trx] = await db
			.select({ number: cashTransactions.number, amountIdr: cashTransactions.amountIdr })
			.from(cashTransactions)
			.where(eq(cashTransactions.id, params.transactionId));
		return {
			summary: `Batalkan transaksi ${trx?.number ?? 'kas'} (${trx ? rupiah(trx.amountIdr) : ''})`,
			impacts: ['Mengubah status menjadi Dibatalkan dan mengeluarkannya dari saldo rekening.']
		};
	},
	resolveBaseTargets: async (params, db) => {
		const [trx] = await db
			.select({ accountId: cashTransactions.accountId })
			.from(cashTransactions)
			.where(eq(cashTransactions.id, params.transactionId));
		return [
			...(trx ? [{ table: 'cash_accounts' as const, id: trx.accountId }] : []),
			{ table: 'cash_transactions' as const, id: params.transactionId }
		];
	},
	execute: async (db, params, context) => {
		const [meta] = await db
			.select({ accountId: cashTransactions.accountId })
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.id, params.transactionId)
				)
			);
		if (!meta) throw new ActionError('Transaksi kas tidak ditemukan');

		await db
			.select({ id: cashAccounts.id })
			.from(cashAccounts)
			.where(
				and(eq(cashAccounts.workspaceId, context.workspaceId), eq(cashAccounts.id, meta.accountId))
			)
			.for('update');

		const openDrafts = await db
			.select({ id: cashReconciliations.id })
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.accountId, meta.accountId),
					eq(cashReconciliations.status, 'draf')
				)
			)
			.orderBy(cashReconciliations.id)
			.for('update');

		const [trx] = await db
			.select()
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.id, params.transactionId)
				)
			)
			.for('update');
		if (!trx) throw new ActionError('Transaksi kas tidak ditemukan');
		if (trx.status === 'dibatalkan') throw new ActionError('Transaksi sudah dibatalkan');
		if (trx.status === 'dicocokkan')
			throw new ActionError('Transaksi hasil pencocokan tidak dapat dibatalkan langsung');
		if (trx.reconciliationId)
			throw new ActionError('Transaksi yang sudah direkonsiliasi tidak dapat dibatalkan');

		const [matchedChild] = await db
			.select({ id: cashTransactions.id })
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.matchedTransactionId, trx.id)
				)
			);
		if (matchedChild) throw new ActionError('Transaksi sudah dirujuk oleh baris pencocokan lain');

		if (openDrafts.length > 0) {
			const removed = await db
				.delete(cashReconciliationItems)
				.where(
					and(
						eq(cashReconciliationItems.workspaceId, context.workspaceId),
						eq(cashReconciliationItems.transactionId, trx.id)
					)
				)
				.returning({ reconciliationId: cashReconciliationItems.reconciliationId });
			const affectedRecIds = [...new Set(removed.map((r) => r.reconciliationId))];
			if (affectedRecIds.length > 0) {
				await db
					.update(cashReconciliations)
					.set({
						version: sql`${cashReconciliations.version} + 1`,
						updatedAt: sql`now()`
					})
					.where(
						and(
							eq(cashReconciliations.workspaceId, context.workspaceId),
							inArray(cashReconciliations.id, affectedRecIds)
						)
					);
			}
		}

		await db
			.update(cashTransactions)
			.set({
				status: 'dibatalkan',
				version: sql`${cashTransactions.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(eq(cashTransactions.workspaceId, context.workspaceId), eq(cashTransactions.id, trx.id))
			);
		await bumpCashAccountVersion(db, context.workspaceId, trx.accountId);

		return {
			entityType: 'cash_transaction',
			entityId: trx.id,
			before: { status: trx.status },
			after: { status: 'dibatalkan', number: trx.number }
		};
	}
});

const cashImportRowInputSchema = z
	.object({
		rowNo: z.number().int().min(1),
		trxDateRaw: z.string().max(40).nullable().optional(),
		description: z.string().max(400).nullable().optional(),
		externalRef: z.string().max(150).nullable().optional(),
		amountRaw: z.string().max(60).nullable().optional(),
		creditInRaw: z.string().max(60).nullable().optional(),
		debitOutRaw: z.string().max(60).nullable().optional()
	})
	.strict();

const cashImportCreate = define({
	type: 'cash_import.create',
	risk: 'R1',
	userOnly: true,
	schema: z
		.object({
			accountId: z.uuid(),
			fileName: text(200),
			fileSha256: z.string().regex(/^[0-9a-f]{64}$/),
			rows: z.array(cashImportRowInputSchema).min(1).max(MAX_IMPORT_ROWS)
		})
		.strict(),
	describe: async (params, db) => {
		const [acc] = await db
			.select({ name: cashAccounts.name })
			.from(cashAccounts)
			.where(eq(cashAccounts.id, params.accountId));
		return {
			summary: `Unggah mutasi ${acc?.name ?? 'rekening'}: ${params.fileName} (${params.rows.length} baris)`,
			impacts: [
				'Menyimpan draf pratinjau impor dan memeriksa duplikasi terhadap mutasi yang sudah tercatat.',
				'Saldo rekening belum berubah.'
			]
		};
	},
	baseTargets: (params) => [{ table: 'cash_accounts', id: params.accountId }],
	execute: async (db, params, context) => {
		const [account] = await db
			.select({ id: cashAccounts.id, archivedAt: cashAccounts.archivedAt })
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, params.accountId)
				)
			)
			.for('update');
		if (!account || account.archivedAt)
			throw new ActionError('Rekening kas tidak ditemukan atau sudah diarsipkan');

		const classified = classifyCashImportRows(params.rows, { accountId: params.accountId });
		const withHash = classified.map((row) => ({
			...row,
			dedupKey: row.dedupBase
				? createHash('sha256').update(row.dedupBase, 'utf8').digest('hex')
				: null
		}));

		const keys = [
			...new Set(withHash.map((r) => r.dedupKey).filter((k): k is string => Boolean(k)))
		];
		const existingSet = new Set<string>();
		if (keys.length > 0) {
			const existingRows = await db
				.select({ dedupKey: cashTransactions.dedupKey })
				.from(cashTransactions)
				.where(
					and(
						eq(cashTransactions.workspaceId, context.workspaceId),
						eq(cashTransactions.accountId, params.accountId),
						sql`${cashTransactions.status} <> 'dibatalkan'`,
						inArray(cashTransactions.dedupKey, keys)
					)
				);
			for (const r of existingRows) {
				if (r.dedupKey) existingSet.add(r.dedupKey);
			}
		}

		const finalRows = withHash.map((row) => {
			if (row.rowStatus === 'siap' && row.dedupKey && existingSet.has(row.dedupKey)) {
				return {
					...row,
					rowStatus: 'duplikat' as const,
					errorReason: 'Transaksi sudah pernah diimpor'
				};
			}
			return row;
		});

		const validRows = finalRows.filter((r) => r.rowStatus === 'siap').length;
		const skippedRows = finalRows.filter((r) => r.rowStatus === 'duplikat').length;
		const errorRows = finalRows.filter((r) => r.rowStatus === 'galat').length;
		const prov = provenance(context);

		const insertedBatch = await db.execute<{ id: string }>(sql`
			INSERT INTO cash_import_batches (
				workspace_id, account_id, file_name, file_sha256,
				total_rows, valid_rows, skipped_rows, error_rows,
				created_by_type, created_by_id, created_by_proposal_id
			) VALUES (
				${context.workspaceId},
				${params.accountId},
				${params.fileName},
				${params.fileSha256},
				${finalRows.length},
				${validRows},
				${skippedRows},
				${errorRows},
				${prov.createdByType},
				${prov.createdById},
				${prov.createdByProposalId}
			)
			ON CONFLICT (workspace_id, account_id, file_sha256)
			WHERE status <> 'dibatalkan'
			DO NOTHING
			RETURNING id
		`);
		const batch = insertedBatch.rows[0];
		if (!batch) throw new ActionError('Berkas mutasi ini sudah pernah diunggah untuk rekening ini');

		await db.insert(cashImportRows).values(
			finalRows.map((row) => ({
				workspaceId: context.workspaceId,
				batchId: batch.id,
				rowNo: row.rowNo,
				trxDate: row.trxDate,
				direction: row.direction,
				amountIdr: row.amountIdr,
				externalRef: row.externalRef,
				description: row.description,
				dedupKey: row.dedupKey,
				rowStatus: row.rowStatus,
				errorReason: row.errorReason
			}))
		);

		return {
			entityType: 'cash_import_batch',
			entityId: batch.id,
			before: null,
			after: {
				accountId: params.accountId,
				fileName: params.fileName,
				totalRows: finalRows.length,
				validRows,
				skippedRows,
				errorRows
			}
		};
	}
});

const cashImportCancel = define({
	type: 'cash_import.cancel',
	risk: 'R1',
	schema: z.object({ batchId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [batch] = await db
			.select({ fileName: cashImportBatches.fileName })
			.from(cashImportBatches)
			.where(eq(cashImportBatches.id, params.batchId));
		return {
			summary: `Batalkan draf impor mutasi ${batch?.fileName ?? ''}`.trim(),
			impacts: ['Menandai draf impor dibatalkan agar berkas bisa diunggah ulang bila perlu.']
		};
	},
	baseTargets: (params) => [{ table: 'cash_import_batches', id: params.batchId }],
	execute: async (db, params, context) => {
		const [batch] = await db
			.select({ id: cashImportBatches.id, status: cashImportBatches.status })
			.from(cashImportBatches)
			.where(
				and(
					eq(cashImportBatches.workspaceId, context.workspaceId),
					eq(cashImportBatches.id, params.batchId)
				)
			)
			.for('update');
		if (!batch) throw new ActionError('Batch impor mutasi tidak ditemukan');
		if (batch.status !== 'draf') throw new ActionError('Hanya draf impor yang dapat dibatalkan');

		await db
			.update(cashImportBatches)
			.set({
				status: 'dibatalkan',
				version: sql`${cashImportBatches.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashImportBatches.workspaceId, context.workspaceId),
					eq(cashImportBatches.id, params.batchId)
				)
			);

		return {
			entityType: 'cash_import_batch',
			entityId: params.batchId,
			before: { status: 'draf' },
			after: { status: 'dibatalkan' }
		};
	}
});

const cashImportCommit = define({
	type: 'cash_import.commit',
	risk: 'R2',
	schema: z.object({ batchId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [batch] = await db
			.select({ fileName: cashImportBatches.fileName, validRows: cashImportBatches.validRows })
			.from(cashImportBatches)
			.where(eq(cashImportBatches.id, params.batchId));
		return {
			summary: `Impor mutasi ${batch?.fileName ?? 'CSV'} (${batch?.validRows ?? 0} baris siap) ke Belum dikategorikan`,
			impacts: [
				'Menyimpan baris siap ke tab Belum dikategorikan sebagai draf.',
				'Saldo rekening belum berubah sampai transaksi dikategorikan atau dicocokkan.'
			]
		};
	},
	resolveBaseTargets: async (params, db) => {
		const [batch] = await db
			.select({ accountId: cashImportBatches.accountId })
			.from(cashImportBatches)
			.where(eq(cashImportBatches.id, params.batchId));
		return [
			...(batch ? [{ table: 'cash_accounts' as const, id: batch.accountId }] : []),
			{ table: 'cash_import_batches' as const, id: params.batchId }
		];
	},
	execute: async (db, params, context) => {
		const [batchMeta] = await db
			.select({ accountId: cashImportBatches.accountId })
			.from(cashImportBatches)
			.where(
				and(
					eq(cashImportBatches.workspaceId, context.workspaceId),
					eq(cashImportBatches.id, params.batchId)
				)
			);
		if (!batchMeta) throw new ActionError('Batch impor mutasi tidak ditemukan');

		const [account] = await db
			.select({ id: cashAccounts.id, archivedAt: cashAccounts.archivedAt })
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, batchMeta.accountId)
				)
			)
			.for('update');
		if (!account || account.archivedAt)
			throw new ActionError('Rekening kas tidak ditemukan atau sudah diarsipkan');

		const [batch] = await db
			.select()
			.from(cashImportBatches)
			.where(
				and(
					eq(cashImportBatches.workspaceId, context.workspaceId),
					eq(cashImportBatches.id, params.batchId)
				)
			)
			.for('update');
		if (!batch) throw new ActionError('Batch impor mutasi tidak ditemukan');
		if (batch.status !== 'draf') throw new ActionError('Batch impor sudah diproses');

		const rows = await db
			.select()
			.from(cashImportRows)
			.where(
				and(
					eq(cashImportRows.workspaceId, context.workspaceId),
					eq(cashImportRows.batchId, params.batchId)
				)
			)
			.orderBy(cashImportRows.rowNo)
			.for('update');

		const readyRows = rows.filter(
			(r) => r.rowStatus === 'siap' && r.trxDate && r.direction && r.amountIdr && r.description
		);
		if (readyRows.length === 0)
			throw new ActionError('Tidak ada baris berstatus Siap untuk diimpor');

		await db.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`kas:${context.workspaceId}`}))`);
		const seqRow = await db.execute<{ seq: number }>(sql`
			SELECT COALESCE(MAX(seq), 0) AS seq FROM cash_transactions WHERE workspace_id = ${context.workspaceId}
		`);
		let currentSeq = Number(seqRow.rows[0].seq);
		const prov = provenance(context);

		let importedCount = 0;
		let duplicateSkipped = 0;

		for (const row of readyRows) {
			const nextSeq = currentSeq + 1;
			const number = `KAS-${String(nextSeq).padStart(4, '0')}`;
			const inserted = await db.execute<{ id: string }>(sql`
				INSERT INTO cash_transactions (
					workspace_id, seq, number, account_id, direction, trx_kind,
					amount_idr, trx_date, external_ref, description, status,
					import_batch_id, dedup_key,
					created_by_type, created_by_id, created_by_proposal_id
				) VALUES (
					${context.workspaceId},
					${nextSeq},
					${number},
					${batch.accountId},
					${row.direction},
					'impor_mutasi',
					${row.amountIdr},
					${row.trxDate}::date,
					${row.externalRef},
					${row.description},
					'draf',
					${batch.id},
					${row.dedupKey},
					${prov.createdByType},
					${prov.createdById},
					${prov.createdByProposalId}
				)
				ON CONFLICT (workspace_id, account_id, dedup_key)
				WHERE dedup_key IS NOT NULL AND status <> 'dibatalkan'
				DO NOTHING
				RETURNING id
			`);
			if (inserted.rows[0]) {
				currentSeq = nextSeq;
				importedCount += 1;
				await db
					.update(cashImportRows)
					.set({ rowStatus: 'diimpor', errorReason: null })
					.where(
						and(eq(cashImportRows.workspaceId, context.workspaceId), eq(cashImportRows.id, row.id))
					);
			} else {
				duplicateSkipped += 1;
				await db
					.update(cashImportRows)
					.set({ rowStatus: 'duplikat', errorReason: 'Transaksi sudah pernah diimpor' })
					.where(
						and(eq(cashImportRows.workspaceId, context.workspaceId), eq(cashImportRows.id, row.id))
					);
			}
		}

		if (importedCount > 0) {
			await bumpCashAccountVersion(db, context.workspaceId, batch.accountId);
		}

		await db
			.update(cashImportBatches)
			.set({
				status: 'selesai',
				validRows: importedCount,
				skippedRows: batch.skippedRows + duplicateSkipped,
				importedCount,
				version: sql`${cashImportBatches.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashImportBatches.workspaceId, context.workspaceId),
					eq(cashImportBatches.id, batch.id)
				)
			);

		return {
			entityType: 'cash_import_batch',
			entityId: batch.id,
			before: { status: 'draf', importedCount: 0 },
			after: { status: 'selesai', importedCount, skippedDuplicates: duplicateSkipped }
		};
	}
});

const signedBalanceIdr = z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000);

const cashReconciliationStart = define({
	type: 'cash_reconciliation.start',
	risk: 'R1',
	schema: z
		.object({
			accountId: z.uuid(),
			periodStart: z.iso.date(),
			periodEnd: z.iso.date(),
			statementEndingBalanceIdr: signedBalanceIdr
		})
		.strict()
		.refine((v) => v.periodEnd >= v.periodStart, { path: ['periodEnd'] }),
	describe: async (params, db) => {
		const [acc] = await db
			.select({ name: cashAccounts.name })
			.from(cashAccounts)
			.where(eq(cashAccounts.id, params.accountId));
		return {
			summary: `Mulai rekonsiliasi ${acc?.name ?? 'rekening'} (${params.periodStart} s.d. ${params.periodEnd})`,
			impacts: ['Membuka sesi draf pencocokan e-statement. Saldo buku belum terkunci.']
		};
	},
	baseTargets: (params) => [{ table: 'cash_accounts', id: params.accountId }],
	execute: async (db, params, context) => {
		const [account] = await db
			.select({ id: cashAccounts.id, archivedAt: cashAccounts.archivedAt })
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, params.accountId)
				)
			)
			.for('update');
		if (!account || account.archivedAt)
			throw new ActionError('Rekening kas tidak ditemukan atau sudah diarsipkan');

		const prov = provenance(context);
		const inserted = await db.execute<{ id: string }>(sql`
			INSERT INTO cash_reconciliations (
				workspace_id, account_id, period_start, period_end,
				statement_ending_balance_idr,
				created_by_type, created_by_id, created_by_proposal_id
			) VALUES (
				${context.workspaceId},
				${params.accountId},
				${params.periodStart}::date,
				${params.periodEnd}::date,
				${params.statementEndingBalanceIdr},
				${prov.createdByType},
				${prov.createdById},
				${prov.createdByProposalId}
			)
			ON CONFLICT (workspace_id, account_id)
			WHERE status = 'draf'
			DO NOTHING
			RETURNING id
		`);
		const row = inserted.rows[0];
		if (!row) throw new ActionError('Rekening ini sudah memiliki sesi rekonsiliasi berstatus Draf');

		return {
			entityType: 'cash_reconciliation',
			entityId: row.id,
			before: null,
			after: {
				accountId: params.accountId,
				periodStart: params.periodStart,
				periodEnd: params.periodEnd,
				statementEndingBalanceIdr: params.statementEndingBalanceIdr,
				status: 'draf'
			}
		};
	}
});

const cashReconciliationToggle = define({
	type: 'cash_reconciliation.toggle',
	risk: 'R1',
	schema: z
		.object({
			reconciliationId: z.uuid(),
			transactionId: z.uuid(),
			checked: z.boolean()
		})
		.strict(),
	describe: async (params, db) => {
		const [trx] = await db
			.select({ number: cashTransactions.number })
			.from(cashTransactions)
			.where(eq(cashTransactions.id, params.transactionId));
		return {
			summary: `${params.checked ? 'Tandai cocok' : 'Lepas tanda'} ${trx?.number ?? 'transaksi'} pada rekonsiliasi`,
			impacts: ['Memperbarui daftar item tercentang pada sesi rekonsiliasi Draf.']
		};
	},
	resolveBaseTargets: async (params, db) => {
		const [rec] = await db
			.select({ accountId: cashReconciliations.accountId })
			.from(cashReconciliations)
			.where(eq(cashReconciliations.id, params.reconciliationId));
		return [
			...(rec ? [{ table: 'cash_accounts' as const, id: rec.accountId }] : []),
			{ table: 'cash_reconciliations' as const, id: params.reconciliationId },
			{ table: 'cash_transactions' as const, id: params.transactionId }
		];
	},
	execute: async (db, params, context) => {
		const [recMeta] = await db
			.select({ accountId: cashReconciliations.accountId })
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, params.reconciliationId)
				)
			);
		if (!recMeta) throw new ActionError('Sesi rekonsiliasi tidak ditemukan');

		await db
			.select({ id: cashAccounts.id })
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, recMeta.accountId)
				)
			)
			.for('update');

		const [rec] = await db
			.select()
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, params.reconciliationId)
				)
			)
			.for('update');
		if (!rec) throw new ActionError('Sesi rekonsiliasi tidak ditemukan');
		if (rec.status !== 'draf')
			throw new ActionError('Hanya sesi rekonsiliasi Draf yang dapat diubah');

		const [trx] = await db
			.select()
			.from(cashTransactions)
			.where(
				and(
					eq(cashTransactions.workspaceId, context.workspaceId),
					eq(cashTransactions.id, params.transactionId)
				)
			)
			.for('update');
		if (!trx) throw new ActionError('Transaksi kas tidak ditemukan');
		if (trx.accountId !== rec.accountId)
			throw new ActionError('Transaksi bukan milik rekening sesi rekonsiliasi ini');
		if (trx.status !== 'terbit')
			throw new ActionError('Hanya transaksi berstatus Terbit yang dapat direkonsiliasi');
		if (trx.reconciliationId)
			throw new ActionError('Transaksi sudah masuk ke rekonsiliasi lain yang selesai');
		if (trx.trxDate > rec.periodEnd)
			throw new ActionError('Tanggal transaksi melewati akhir periode rekonsiliasi');

		if (params.checked) {
			await db
				.insert(cashReconciliationItems)
				.values({
					workspaceId: context.workspaceId,
					reconciliationId: rec.id,
					transactionId: trx.id,
					accountId: rec.accountId
				})
				.onConflictDoNothing();
		} else {
			await db
				.delete(cashReconciliationItems)
				.where(
					and(
						eq(cashReconciliationItems.workspaceId, context.workspaceId),
						eq(cashReconciliationItems.reconciliationId, rec.id),
						eq(cashReconciliationItems.transactionId, trx.id)
					)
				);
		}

		await db
			.update(cashReconciliations)
			.set({ version: sql`${cashReconciliations.version} + 1`, updatedAt: sql`now()` })
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, rec.id)
				)
			);

		return {
			entityType: 'cash_reconciliation',
			entityId: rec.id,
			before: { checked: !params.checked, transactionId: trx.id },
			after: { checked: params.checked, transactionId: trx.id }
		};
	}
});

const cashReconciliationCancel = define({
	type: 'cash_reconciliation.cancel',
	risk: 'R1',
	schema: z.object({ reconciliationId: z.uuid() }).strict(),
	describe: () => ({
		summary: 'Batalkan sesi rekonsiliasi Draf',
		impacts: ['Membatalkan draf pencocokan tanpa menandai transaksi sebagai terekonsiliasi.']
	}),
	resolveBaseTargets: async (params, db) => {
		const [rec] = await db
			.select({ accountId: cashReconciliations.accountId })
			.from(cashReconciliations)
			.where(eq(cashReconciliations.id, params.reconciliationId));
		return [
			...(rec ? [{ table: 'cash_accounts' as const, id: rec.accountId }] : []),
			{ table: 'cash_reconciliations' as const, id: params.reconciliationId }
		];
	},
	execute: async (db, params, context) => {
		const [recMeta] = await db
			.select({ accountId: cashReconciliations.accountId })
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, params.reconciliationId)
				)
			);
		if (!recMeta) throw new ActionError('Sesi rekonsiliasi tidak ditemukan');

		await db
			.select({ id: cashAccounts.id })
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, recMeta.accountId)
				)
			)
			.for('update');

		const [rec] = await db
			.select()
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, params.reconciliationId)
				)
			)
			.for('update');
		if (!rec) throw new ActionError('Sesi rekonsiliasi tidak ditemukan');
		if (rec.status !== 'draf')
			throw new ActionError('Hanya sesi rekonsiliasi Draf yang dapat dibatalkan');

		await db
			.delete(cashReconciliationItems)
			.where(
				and(
					eq(cashReconciliationItems.workspaceId, context.workspaceId),
					eq(cashReconciliationItems.reconciliationId, rec.id)
				)
			);

		await db
			.update(cashReconciliations)
			.set({
				status: 'dibatalkan',
				version: sql`${cashReconciliations.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, rec.id)
				)
			);

		return {
			entityType: 'cash_reconciliation',
			entityId: rec.id,
			before: { status: 'draf' },
			after: { status: 'dibatalkan' }
		};
	}
});

const cashReconciliationComplete = define({
	type: 'cash_reconciliation.complete',
	risk: 'R2',
	schema: z.object({ reconciliationId: z.uuid() }).strict(),
	describe: async (params, db) => {
		const [rec] = await db
			.select({
				periodStart: cashReconciliations.periodStart,
				periodEnd: cashReconciliations.periodEnd
			})
			.from(cashReconciliations)
			.where(eq(cashReconciliations.id, params.reconciliationId));
		return {
			summary: `Selesaikan rekonsiliasi (${rec?.periodStart ?? ''} s.d. ${rec?.periodEnd ?? ''})`,
			impacts: [
				'Mengunci seluruh transaksi tercentang dengan tanda rekonsiliasi (tidak dapat dibatalkan lagi).',
				'Memerlukan selisih tepat Rp0 terhadap saldo akhir e-statement.'
			]
		};
	},
	resolveBaseTargets: async (params, db) => {
		const [rec] = await db
			.select({ accountId: cashReconciliations.accountId })
			.from(cashReconciliations)
			.where(eq(cashReconciliations.id, params.reconciliationId));
		const items = await db
			.select({ transactionId: cashReconciliationItems.transactionId })
			.from(cashReconciliationItems)
			.where(eq(cashReconciliationItems.reconciliationId, params.reconciliationId));
		const trxIds = [...new Set(items.map((i) => i.transactionId))].sort();
		return [
			...(rec ? [{ table: 'cash_accounts' as const, id: rec.accountId }] : []),
			{ table: 'cash_reconciliations' as const, id: params.reconciliationId },
			...trxIds.map((id) => ({ table: 'cash_transactions' as const, id }))
		];
	},
	execute: async (db, params, context) => {
		const [recMeta] = await db
			.select({ accountId: cashReconciliations.accountId })
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, params.reconciliationId)
				)
			);
		if (!recMeta) throw new ActionError('Sesi rekonsiliasi tidak ditemukan');

		const [account] = await db
			.select({
				id: cashAccounts.id,
				openingBalanceIdr: cashAccounts.openingBalanceIdr,
				archivedAt: cashAccounts.archivedAt
			})
			.from(cashAccounts)
			.where(
				and(
					eq(cashAccounts.workspaceId, context.workspaceId),
					eq(cashAccounts.id, recMeta.accountId)
				)
			)
			.for('update');
		if (!account || account.archivedAt)
			throw new ActionError('Rekening kas tidak ditemukan atau sudah diarsipkan');

		const [rec] = await db
			.select()
			.from(cashReconciliations)
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, params.reconciliationId)
				)
			)
			.for('update');
		if (!rec) throw new ActionError('Sesi rekonsiliasi tidak ditemukan');
		if (rec.status !== 'draf')
			throw new ActionError('Hanya sesi rekonsiliasi Draf yang dapat diselesaikan');

		const items = await db
			.select({ transactionId: cashReconciliationItems.transactionId })
			.from(cashReconciliationItems)
			.where(
				and(
					eq(cashReconciliationItems.workspaceId, context.workspaceId),
					eq(cashReconciliationItems.reconciliationId, rec.id)
				)
			);
		const trxIds = [...new Set(items.map((i) => i.transactionId))].sort();

		const lockedTrxs =
			trxIds.length > 0
				? await db
						.select()
						.from(cashTransactions)
						.where(
							and(
								eq(cashTransactions.workspaceId, context.workspaceId),
								inArray(cashTransactions.id, trxIds)
							)
						)
						.orderBy(cashTransactions.id)
						.for('update')
				: [];
		if (lockedTrxs.length !== trxIds.length)
			throw new ActionError('Sebagian transaksi tercentang tidak ditemukan');

		let checkedNetIdr = 0;
		for (const trx of lockedTrxs) {
			if (trx.accountId !== rec.accountId)
				throw new ActionError('Transaksi tercentang tidak cocok dengan rekening rekonsiliasi');
			if (trx.status !== 'terbit')
				throw new ActionError('Ada transaksi tercentang yang tidak berstatus Terbit');
			if (trx.reconciliationId)
				throw new ActionError('Ada transaksi tercentang yang sudah direkonsiliasi');
			if (trx.trxDate > rec.periodEnd)
				throw new ActionError('Ada transaksi tercentang yang melewati periode rekonsiliasi');
			checkedNetIdr += trx.direction === 'masuk' ? trx.amountIdr : -trx.amountIdr;
		}

		const sums = await db.execute<{ prior_reconciled_net: string; book_net: string }>(sql`
			SELECT
				COALESCE(SUM(CASE WHEN direction = 'masuk' THEN amount_idr ELSE -amount_idr END)
					FILTER (WHERE reconciliation_id IS NOT NULL), 0)::text AS prior_reconciled_net,
				COALESCE(SUM(CASE WHEN direction = 'masuk' THEN amount_idr ELSE -amount_idr END), 0)::text AS book_net
			FROM cash_transactions
			WHERE workspace_id = ${context.workspaceId}
				AND account_id = ${rec.accountId}
				AND status = 'terbit'
				AND trx_date <= ${rec.periodEnd}::date
		`);
		const openingReconciledBalanceIdr =
			account.openingBalanceIdr + Number(sums.rows[0].prior_reconciled_net);
		const bookEndingBalanceIdr = account.openingBalanceIdr + Number(sums.rows[0].book_net);
		const reconciledTotalIdr = openingReconciledBalanceIdr + checkedNetIdr;
		const diffIdr = rec.statementEndingBalanceIdr - reconciledTotalIdr;

		if (diffIdr !== 0)
			throw new ActionError(
				`Selisih rekonsiliasi masih ${rupiah(diffIdr)}; harus tepat Rp0 untuk menyelesaikan`
			);

		if (trxIds.length > 0) {
			await db
				.update(cashTransactions)
				.set({
					reconciliationId: rec.id,
					reconciledAt: sql`now()`,
					version: sql`${cashTransactions.version} + 1`,
					updatedAt: sql`now()`
				})
				.where(
					and(
						eq(cashTransactions.workspaceId, context.workspaceId),
						inArray(cashTransactions.id, trxIds)
					)
				);
		}

		await db
			.update(cashReconciliations)
			.set({
				status: 'selesai',
				bookEndingBalanceIdr,
				completedAt: sql`now()`,
				version: sql`${cashReconciliations.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(cashReconciliations.workspaceId, context.workspaceId),
					eq(cashReconciliations.id, rec.id)
				)
			);
		await bumpCashAccountVersion(db, context.workspaceId, rec.accountId);

		return {
			entityType: 'cash_reconciliation',
			entityId: rec.id,
			before: { status: 'draf', reconciledCount: 0 },
			after: {
				status: 'selesai',
				reconciledCount: trxIds.length,
				statementEndingBalanceIdr: rec.statementEndingBalanceIdr,
				bookEndingBalanceIdr
			}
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
		rosterRelease,
		salesOrderCreate,
		salesOrderSetStatus,
		salesOrderShip,
		salesOrderReturn,
		salesImportCreate,
		salesImportCancel,
		salesImportCommit,
		contactIdentityLink,
		contactIdentityUnlink,
		cashAccountCreate,
		cashAccountArchive,
		cashCategoryCreate,
		cashCategoryArchive,
		cashTransactionCreateDraft,
		cashTransactionRecordIn,
		cashTransactionRecordOut,
		cashTransactionCategorize,
		cashTransactionMatch,
		cashTransactionVoid,
		cashImportCreate,
		cashImportCancel,
		cashImportCommit,
		cashReconciliationStart,
		cashReconciliationToggle,
		cashReconciliationCancel,
		cashReconciliationComplete
	].map((definition) => [definition.type, definition])
);

export function findAction(type: string) {
	return registry.get(type);
}

export function registeredActionTypes() {
	return [...registry.keys()];
}
