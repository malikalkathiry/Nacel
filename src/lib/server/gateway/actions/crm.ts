import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { dealStageLabels, dealStages, type DealStage } from '../../../crm/deals.js';
import { leadStatusLabels, leadStatuses, type LeadStatus } from '../../../crm/leads.js';
import { resolveContactAddress, setPrimaryChannels, splitChannels } from '../../channels.js';
import { config } from '../../config.js';
import type { Database } from '../../db/context.js';
import { contacts, deals, leads, organizations } from '../../db/schema.js';
import { executeComposioTool } from '../../medsos/managed-oauth.js';
import { addActivity, appendMessage } from '../../crm/write.js';
import { hasSecret } from '../../vault/index.js';
import { ActionError, type ActionDefinition } from '../types.js';
import {
	contactSource,
	define,
	extraChannelFields,
	nullableText,
	optionalText,
	phoneE164,
	provenance,
	rupiah,
	text
} from './shared.js';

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
			phoneE164: phoneE164.optional(),
			email: z.email().max(254).optional(),
			source: contactSource.optional(),
			notes: optionalText(1000),
			organizationId: z.uuid().optional(),
			...extraChannelFields
		})
		.strict(),
	describe: (params) => ({
		summary: `Tambah kontak "${params.name}"`,
		impacts: ['Membuat satu kontak baru. Bisa diarsipkan lagi.']
	}),
	baseTargets: (params) =>
		params.organizationId ? [{ table: 'organizations', id: params.organizationId }] : [],
	execute: async (db, params, context) => {
		const { fields, channels } = splitChannels(params);
		const [row] = await db
			.insert(contacts)
			.values({ workspaceId: context.workspaceId, ...fields, ...provenance(context) })
			.returning({ id: contacts.id, name: contacts.name, version: contacts.version });
		await setPrimaryChannels(
			db,
			context,
			{ contactId: row.id },
			{
				whatsapp: fields.phoneE164,
				email: fields.email,
				...channels
			}
		);
		return { entityType: 'contact', entityId: row.id, before: null, after: row };
	}
});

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
			phoneE164: phoneE164.nullable().optional(),
			email: z.email().max(254).nullable().optional(),
			source: contactSource.nullable().optional(),
			notes: nullableText(1000),
			organizationId: z.uuid().nullable().optional(),
			...extraChannelFields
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
		const { contactId, version, ...rest } = params;
		const { fields: changes, channels } = splitChannels(rest);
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
		await setPrimaryChannels(
			db,
			context,
			{ contactId },
			{
				whatsapp: changes.phoneE164,
				email: changes.email,
				...channels
			}
		);
		return {
			entityType: 'contact',
			entityId: contactId,
			before: { version },
			after: { version: version + 1, changed: [...Object.keys(patch), ...Object.keys(channels)] }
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

const contactRestore = define({
	type: 'contact.restore',
	risk: 'R1',
	schema: z.object({ contactId: z.uuid(), version: z.number().int().min(1) }).strict(),
	baseTargets: (params) => [{ table: 'contacts', id: params.contactId }],
	describe: async (params, db) => {
		const [row] = await db
			.select({ name: contacts.name })
			.from(contacts)
			.where(eq(contacts.id, params.contactId));
		return {
			summary: `Kembalikan kontak "${row?.name ?? ''}" dari arsip`,
			impacts: ['Kontak muncul lagi di daftar dan bisa dipilih di deal dan pesanan.']
		};
	},
	execute: async (db, params, context) => {
		const [before] = await db
			.select({ version: contacts.version, archivedAt: contacts.archivedAt })
			.from(contacts)
			.where(and(eq(contacts.workspaceId, context.workspaceId), eq(contacts.id, params.contactId)))
			.for('update');
		if (!before || !before.archivedAt) throw new ActionError('Kontak diarsipkan tidak ditemukan');
		if (before.version !== params.version)
			throw new ActionError('Kontak sudah berubah. Muat ulang lalu coba lagi.');
		await db
			.update(contacts)
			.set({
				archivedAt: null,
				version: sql`${contacts.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(and(eq(contacts.workspaceId, context.workspaceId), eq(contacts.id, params.contactId)));
		return {
			entityType: 'contact',
			entityId: params.contactId,
			before: { version: before.version, archived: true },
			after: { version: before.version + 1, archived: false }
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
			phoneE164: phoneE164.optional(),
			email: z.email().max(254).optional(),
			source: contactSource.optional(),
			notes: optionalText(1000),
			...extraChannelFields
		})
		.strict(),
	describe: (params) => ({
		summary: `Tambah lead "${params.name}"`,
		impacts: ['Membuat satu lead baru berstatus Baru. Belum menjadi kontak.']
	}),
	execute: async (db, params, context) => {
		const { fields, channels } = splitChannels(params);
		const [row] = await db
			.insert(leads)
			.values({ workspaceId: context.workspaceId, ...fields, ...provenance(context) })
			.returning({ id: leads.id, name: leads.name, version: leads.version });
		await setPrimaryChannels(
			db,
			context,
			{ leadId: row.id },
			{
				whatsapp: fields.phoneE164,
				email: fields.email,
				...channels
			}
		);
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
		await addActivity(
			db,
			context,
			{ leadId: params.leadId },
			{
				kind: 'status',
				body: `Status lead: ${leadStatusLabels[lead.status as LeadStatus]} → ${leadStatusLabels[params.status]}`
			}
		);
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
		await addActivity(
			db,
			context,
			{ dealId: params.dealId },
			{
				kind: 'tahap',
				body: `Tahap deal: ${dealStageLabels[before.stage as DealStage]} → ${dealStageLabels[params.stage]}${params.lostReason ? ` (${params.lostReason})` : ''}`
			}
		);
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
		const prov = provenance(context);
		await db.execute(sql`
			INSERT INTO contact_identities (
				workspace_id, contact_id, channel, handle, verified, is_primary,
				created_by_type, created_by_id, created_by_proposal_id
			)
			SELECT workspace_id, ${contact.id}, channel, handle, verified, is_primary,
				${prov.createdByType}, ${prov.createdById}, ${prov.createdByProposalId}
			FROM contact_identities
			WHERE workspace_id = ${context.workspaceId} AND lead_id = ${params.leadId}
			ON CONFLICT DO NOTHING
		`);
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
		await addActivity(
			db,
			context,
			{ contactId: contact.id },
			{
				kind: 'status',
				body: `Dikonversi dari lead${deal ? ` dan deal "${params.dealTitle}" dibuat` : ''}`
			}
		);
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

const whatsappSend = define({
	type: 'whatsapp.send',
	risk: 'R2',
	schema: z
		.object({
			toNumber: phoneE164.optional(),
			contactId: z.uuid().optional(),
			channelId: z.uuid().optional(),
			message: z.string().trim().min(1).max(2000),
			phoneNumberId: z.string().trim().min(1).max(60).optional()
		})
		.strict()
		.refine((params) => Boolean(params.toNumber) !== Boolean(params.contactId), {
			path: ['contactId']
		})
		.refine((params) => !params.channelId || params.contactId, { path: ['channelId'] }),
	baseTargets: (params) => (params.contactId ? [{ table: 'contacts', id: params.contactId }] : []),
	describe: async (params, db) => {
		const contact = params.contactId
			? await resolveContactAddress(db, null, params.contactId, 'whatsapp', params.channelId)
			: null;
		const target = contact
			? `${contact.name} (${contact.address ?? 'belum ada nomor WhatsApp'})`
			: (params.toNumber ?? 'kontak tidak ditemukan');
		return {
			summary: `Kirim pesan WhatsApp ke ${target}`,
			impacts: [
				'Mengirim pesan WhatsApp keluar melalui akun WhatsApp Business yang terhubung di Koneksi.',
				'Penerima akan menerima pesan ini secara langsung setelah disetujui.'
			]
		};
	},
	execute: async (db, params, context) => {
		const contact = params.contactId
			? await resolveContactAddress(
					db,
					context.workspaceId,
					params.contactId,
					'whatsapp',
					params.channelId
				)
			: null;
		if (params.contactId && !contact) throw new ActionError('Kontak tidak ditemukan');
		const destination = contact ? contact.address : params.toNumber;
		if (!destination || !phoneE164.safeParse(destination).success)
			throw new ActionError('Kontak ini belum punya nomor WhatsApp yang valid');
		const apiKey = config.oauthEnv.COMPOSIO_API_KEY;
		if (!apiKey) throw new ActionError('Layanan OAuth Composio belum dikonfigurasi di server');
		const connected = await hasSecret(db, {
			workspaceId: context.workspaceId,
			kind: 'crm_whatsapp_composio'
		});
		if (!connected) {
			throw new ActionError(
				'WhatsApp Business belum terhubung. Hubungkan di menu Koneksi terlebih dahulu.'
			);
		}
		const toNumber = destination.replace(/^\+/, '');
		const res = await executeComposioTool(apiKey, {
			slug: 'WHATSAPP_SEND_MESSAGE',
			userId: context.workspaceId,
			arguments: {
				to_number: toNumber,
				text: params.message,
				...(params.phoneNumberId ? { phone_number_id: params.phoneNumberId } : {})
			}
		});
		if (!res.ok) {
			throw new ActionError(res.error ?? 'Gagal mengirim pesan WhatsApp');
		}
		await appendMessage(db, context, {
			channel: 'whatsapp',
			peer: destination,
			peerName: contact?.name,
			direction: 'keluar',
			body: params.message,
			source: 'kirim'
		});
		return {
			entityType: 'whatsapp_message',
			entityId: randomUUID(),
			before: null,
			after: {
				toNumber: destination,
				contactId: params.contactId ?? null,
				sentVia: 'whatsapp_composio'
			}
		};
	}
});

export const crmActions: ActionDefinition[] = [
	organizationCreate,
	contactCreate,
	contactUpdate,
	contactArchive,
	contactRestore,
	organizationUpdate,
	organizationArchive,
	leadCreate,
	leadSetStatus,
	leadConvert,
	dealCreate,
	dealMoveStage,
	whatsappSend
];
