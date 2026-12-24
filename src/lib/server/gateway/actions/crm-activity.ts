import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	activityKindLabels,
	manualActivityKinds,
	maxTagsPerPerson,
	maxTagsPerWorkspace,
	messageDirections,
	normalizePeer,
	normalizeTagName,
	taskPriorities,
	taskStatuses,
	conversationStatuses
} from '../../../crm/activity.js';
import { channelKindLabels, channelKinds } from '../../../contact-channels.js';
import type { Database } from '../../db/context.js';
import {
	contactIdentities,
	contacts,
	crmConversations,
	crmTagLinks,
	crmTags,
	crmTasks,
	deals,
	leads
} from '../../db/schema.js';
import { addActivity, appendMessage, type ActivityOwner } from '../../crm/write.js';
import { ActionError, type ActionDefinition } from '../types.js';
import { define, optionalText, provenance, text } from './shared.js';

const dateOnly = z
	.string()
	.regex(/^\d{4}-\d{2}-\d{2}$/)
	.refine((value) => !Number.isNaN(Date.parse(value)));

const ownerIds = {
	contactId: z.uuid().optional(),
	leadId: z.uuid().optional(),
	dealId: z.uuid().optional()
};
const ownerCount = (params: { contactId?: string; leadId?: string; dealId?: string }) =>
	[params.contactId, params.leadId, params.dealId].filter(Boolean).length;

function ownerOf(params: {
	contactId?: string;
	leadId?: string;
	dealId?: string;
}): ActivityOwner | null {
	if (params.contactId) return { contactId: params.contactId };
	if (params.leadId) return { leadId: params.leadId };
	if (params.dealId) return { dealId: params.dealId };
	return null;
}

async function ownerName(db: Database, owner: ActivityOwner) {
	if ('contactId' in owner) {
		const [row] = await db
			.select({ name: contacts.name })
			.from(contacts)
			.where(and(eq(contacts.id, owner.contactId), isNull(contacts.archivedAt)));
		return row ? { kind: 'kontak', name: row.name } : null;
	}
	if ('leadId' in owner) {
		const [row] = await db
			.select({ name: leads.name })
			.from(leads)
			.where(eq(leads.id, owner.leadId));
		return row ? { kind: 'lead', name: row.name } : null;
	}
	const [row] = await db
		.select({ name: deals.title })
		.from(deals)
		.where(eq(deals.id, owner.dealId));
	return row ? { kind: 'deal', name: row.name } : null;
}

async function requireOwner(db: Database, owner: ActivityOwner) {
	const found = await ownerName(db, owner);
	if (!found) throw new ActionError('Kontak, lead, atau deal tidak ditemukan');
	return found;
}

const activityAdd = define({
	type: 'crm_activity.add',
	risk: 'R1',
	schema: z
		.object({
			...ownerIds,
			kind: z.enum(manualActivityKinds),
			direction: z.enum(messageDirections).optional(),
			body: text(2000)
		})
		.strict()
		.refine((params) => ownerCount(params) === 1, { path: ['contactId'] })
		.refine((params) => !params.direction || params.kind === 'panggilan', { path: ['direction'] }),
	describe: async (params, db) => {
		const target = await ownerName(db, ownerOf(params)!);
		return {
			summary: `Catat ${activityKindLabels[params.kind].toLowerCase()} pada ${target ? `${target.kind} "${target.name}"` : 'data yang tidak ditemukan'}`,
			impacts: [
				'Menambah satu baris di linimasa. Linimasa tidak bisa diubah, koreksi dengan catatan baru.'
			]
		};
	},
	execute: async (db, params, context) => {
		const owner = ownerOf(params)!;
		await requireOwner(db, owner);
		await addActivity(db, context, owner, {
			kind: params.kind,
			body: params.body,
			direction: params.direction
		});
		return {
			entityType: Object.keys(owner)[0].replace('Id', ''),
			entityId: Object.values(owner)[0],
			before: null,
			after: { kind: params.kind }
		};
	}
});

const taskCreate = define({
	type: 'crm_task.create',
	risk: 'R1',
	schema: z
		.object({
			title: text(200),
			notes: optionalText(1000),
			dueDate: dateOnly.optional(),
			priority: z.enum(taskPriorities).optional(),
			...ownerIds
		})
		.strict()
		.refine((params) => ownerCount(params) <= 1, { path: ['contactId'] }),
	describe: (params) => ({
		summary: `Tambah tugas "${params.title}"${params.dueDate ? `, tenggat ${params.dueDate}` : ''}`,
		impacts: ['Membuat satu tugas tindak lanjut. Bisa diubah atau dibatalkan lagi.']
	}),
	execute: async (db, params, context) => {
		const owner = ownerOf(params);
		if (owner) await requireOwner(db, owner);
		const [row] = await db
			.insert(crmTasks)
			.values({
				workspaceId: context.workspaceId,
				title: params.title,
				notes: params.notes,
				dueDate: params.dueDate,
				priority: params.priority,
				...owner,
				...provenance(context)
			})
			.returning({ id: crmTasks.id, title: crmTasks.title, version: crmTasks.version });
		if (owner) {
			await addActivity(db, context, owner, {
				kind: 'tugas',
				body: `Tugas dibuat: ${params.title}${params.dueDate ? ` (tenggat ${params.dueDate})` : ''}`
			});
		}
		return { entityType: 'crm_task', entityId: row.id, before: null, after: row };
	}
});

async function lockTask(db: Database, workspaceId: string, taskId: string, version: number) {
	const [task] = await db
		.select()
		.from(crmTasks)
		.where(and(eq(crmTasks.workspaceId, workspaceId), eq(crmTasks.id, taskId)))
		.for('update');
	if (!task) throw new ActionError('Tugas tidak ditemukan');
	if (task.version !== version)
		throw new ActionError('Tugas sudah berubah. Muat ulang lalu coba lagi.');
	return task;
}

async function taskTitle(db: Database, taskId: string) {
	const [row] = await db
		.select({ title: crmTasks.title })
		.from(crmTasks)
		.where(eq(crmTasks.id, taskId));
	return row?.title ?? '';
}

const taskUpdate = define({
	type: 'crm_task.update',
	risk: 'R1',
	schema: z
		.object({
			taskId: z.uuid(),
			version: z.number().int().min(1),
			title: text(200).optional(),
			notes: text(1000).nullable().optional(),
			dueDate: dateOnly.nullable().optional(),
			priority: z.enum(taskPriorities).optional()
		})
		.strict(),
	baseTargets: (params) => [{ table: 'crm_tasks', id: params.taskId }],
	describe: async (params, db) => ({
		summary: `Ubah tugas "${params.title ?? (await taskTitle(db, params.taskId))}"`,
		impacts: ['Mengubah satu tugas. Nilai sebelumnya tercatat di Audit.']
	}),
	execute: async (db, params, context) => {
		const { taskId, version, ...changes } = params;
		const task = await lockTask(db, context.workspaceId, taskId, version);
		const patch = Object.fromEntries(
			Object.entries(changes).filter(([, value]) => value !== undefined)
		);
		await db
			.update(crmTasks)
			.set({ ...patch, version: sql`${crmTasks.version} + 1`, updatedAt: sql`now()` })
			.where(and(eq(crmTasks.workspaceId, context.workspaceId), eq(crmTasks.id, taskId)));
		return {
			entityType: 'crm_task',
			entityId: taskId,
			before: { version: task.version },
			after: { version: version + 1, changed: Object.keys(patch) }
		};
	}
});

const taskSetStatus = define({
	type: 'crm_task.set_status',
	risk: 'R1',
	schema: z
		.object({ taskId: z.uuid(), version: z.number().int().min(1), status: z.enum(taskStatuses) })
		.strict(),
	baseTargets: (params) => [{ table: 'crm_tasks', id: params.taskId }],
	describe: async (params, db) => ({
		summary: `Tandai tugas "${await taskTitle(db, params.taskId)}" ${params.status === 'terbuka' ? 'dibuka kembali' : params.status}`,
		impacts: ['Hanya mengubah status tugas. Bisa diubah lagi.']
	}),
	execute: async (db, params, context) => {
		const task = await lockTask(db, context.workspaceId, params.taskId, params.version);
		if (task.status === params.status) throw new ActionError('Tugas sudah berstatus itu');
		await db
			.update(crmTasks)
			.set({
				status: params.status,
				completedAt: params.status === 'selesai' ? sql`now()` : null,
				version: sql`${crmTasks.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(and(eq(crmTasks.workspaceId, context.workspaceId), eq(crmTasks.id, params.taskId)));
		const owner = ownerOf({
			contactId: task.contactId ?? undefined,
			leadId: task.leadId ?? undefined,
			dealId: task.dealId ?? undefined
		});
		if (owner) {
			const verb = { terbuka: 'dibuka kembali', selesai: 'selesai', dibatalkan: 'dibatalkan' }[
				params.status
			];
			await addActivity(db, context, owner, {
				kind: 'tugas',
				body: `Tugas ${verb}: ${task.title}`
			});
		}
		return {
			entityType: 'crm_task',
			entityId: params.taskId,
			before: { status: task.status, version: task.version },
			after: { status: params.status, version: task.version + 1 }
		};
	}
});

const tagSet = define({
	type: 'crm_tag.set',
	risk: 'R1',
	schema: z
		.object({
			contactId: z.uuid().optional(),
			leadId: z.uuid().optional(),
			names: z.array(text(40)).max(maxTagsPerPerson)
		})
		.strict()
		.refine((params) => Boolean(params.contactId) !== Boolean(params.leadId), {
			path: ['contactId']
		})
		.transform((params) => {
			const seen = new Map<string, string>();
			for (const raw of params.names) {
				const name = normalizeTagName(raw);
				if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
			}
			return { ...params, names: [...seen.values()] };
		}),
	describe: async (params, db) => {
		const target = await ownerName(db, ownerOf(params)!);
		return {
			summary: `Atur tag ${target ? `${target.kind} "${target.name}"` : ''}: ${params.names.join(', ') || 'tanpa tag'}`,
			impacts: ['Mengganti seluruh tag satu kontak atau lead. Tag yang tidak dipakai lagi dihapus.']
		};
	},
	execute: async (db, params, context) => {
		const owner = ownerOf(params)!;
		await requireOwner(db, owner);
		const ownerColumn = 'contactId' in owner ? crmTagLinks.contactId : crmTagLinks.leadId;
		const ownerId = Object.values(owner)[0];
		const current = await db
			.select({ tagId: crmTagLinks.tagId, name: crmTags.name })
			.from(crmTagLinks)
			.innerJoin(
				crmTags,
				and(eq(crmTags.workspaceId, crmTagLinks.workspaceId), eq(crmTags.id, crmTagLinks.tagId))
			)
			.where(and(eq(crmTagLinks.workspaceId, context.workspaceId), eq(ownerColumn, ownerId)));
		const wanted = new Set(params.names.map((name) => name.toLowerCase()));
		const have = new Set(current.map((row) => row.name.toLowerCase()));
		const removed = current.filter((row) => !wanted.has(row.name.toLowerCase()));
		const added = params.names.filter((name) => !have.has(name.toLowerCase()));
		if (added.length) {
			const [{ total }] = await db.select({ total: sql<number>`count(*)::int` }).from(crmTags);
			if (total + added.length > maxTagsPerWorkspace) {
				throw new ActionError(
					`Tag terlalu banyak (maksimal ${maxTagsPerWorkspace}). Pakai tag yang sudah ada.`
				);
			}
			await db
				.insert(crmTags)
				.values(
					added.map((name) => ({ workspaceId: context.workspaceId, name, ...provenance(context) }))
				)
				.onConflictDoNothing();
			const ids = await db
				.select({ id: crmTags.id })
				.from(crmTags)
				.where(
					inArray(
						sql`lower(${crmTags.name})`,
						added.map((name) => name.toLowerCase())
					)
				);
			await db
				.insert(crmTagLinks)
				.values(ids.map((tag) => ({ workspaceId: context.workspaceId, tagId: tag.id, ...owner })))
				.onConflictDoNothing();
		}
		if (removed.length) {
			const ids = removed.map((row) => row.tagId);
			await db
				.delete(crmTagLinks)
				.where(and(eq(ownerColumn, ownerId), inArray(crmTagLinks.tagId, ids)));
			await db
				.delete(crmTags)
				.where(
					and(
						inArray(crmTags.id, ids),
						sql`NOT EXISTS (SELECT 1 FROM crm_tag_links l WHERE l.workspace_id = ${crmTags.workspaceId} AND l.tag_id = ${crmTags.id})`
					)
				);
		}
		return {
			entityType: 'contactId' in owner ? 'contact' : 'lead',
			entityId: ownerId,
			before: { tags: current.map((row) => row.name).sort() },
			after: { tags: [...params.names].sort() }
		};
	}
});

async function resolvePeer(
	db: Database,
	workspaceId: string,
	params: {
		channel: (typeof channelKinds)[number];
		peer?: string;
		contactId?: string;
		leadId?: string;
	}
) {
	if (params.peer) {
		const peer = normalizePeer(params.channel, params.peer);
		if (!peer)
			throw new ActionError(`Alamat tidak valid untuk kanal ${channelKindLabels[params.channel]}`);
		return peer;
	}
	const ownerColumn = params.contactId ? contactIdentities.contactId : contactIdentities.leadId;
	const [row] = await db
		.select({ handle: contactIdentities.handle })
		.from(contactIdentities)
		.where(
			and(
				eq(contactIdentities.workspaceId, workspaceId),
				eq(ownerColumn, (params.contactId ?? params.leadId)!),
				eq(contactIdentities.channel, params.channel)
			)
		)
		.orderBy(desc(contactIdentities.isPrimary), asc(contactIdentities.createdAt))
		.limit(1);
	if (!row) {
		throw new ActionError(
			`Belum ada ${channelKindLabels[params.channel]} di data orang ini. Tambahkan dulu di data kontaknya.`
		);
	}
	return row.handle;
}

const messageLog = define({
	type: 'crm_message.log',
	risk: 'R1',
	schema: z
		.object({
			channel: z.enum(channelKinds),
			direction: z.enum(messageDirections),
			body: text(4000),
			contactId: z.uuid().optional(),
			leadId: z.uuid().optional(),
			peer: text(200).optional(),
			peerName: optionalText(120)
		})
		.strict()
		.refine(
			(params) => [params.contactId, params.leadId, params.peer].filter(Boolean).length === 1,
			{
				path: ['peer']
			}
		),
	describe: async (params, db) => {
		const owner = ownerOf(params);
		const target = owner ? await ownerName(db, owner) : null;
		return {
			summary:
				`Catat pesan ${params.direction} lewat ${channelKindLabels[params.channel]} ${params.peer ? `(${params.peer})` : target ? `untuk ${target.kind} "${target.name}"` : ''}`.trim(),
			impacts: ['Hanya mencatat pesan yang terjadi di luar Nacel. Tidak ada pesan yang dikirim.']
		};
	},
	execute: async (db, params, context) => {
		const owner = ownerOf(params);
		if (owner) await requireOwner(db, owner);
		const peer = await resolvePeer(db, context.workspaceId, params);
		const result = await appendMessage(db, context, {
			channel: params.channel,
			peer,
			peerName: params.peerName,
			direction: params.direction,
			body: params.body,
			source: 'manual'
		});
		return {
			entityType: 'crm_conversation',
			entityId: result.conversationId,
			before: null,
			after: { messageId: result.messageId, channel: params.channel, direction: params.direction }
		};
	}
});

const messageReceive = define({
	type: 'crm_message.receive',
	risk: 'R1',
	userOnly: true,
	allowSystem: true,
	schema: z
		.object({
			channel: z.enum(channelKinds),
			peer: text(200),
			peerName: optionalText(120),
			externalId: text(200),
			body: text(4000),
			occurredAt: z.iso.datetime({ offset: true }).optional()
		})
		.strict(),
	describe: (params) => ({
		summary: `Pesan masuk lewat ${channelKindLabels[params.channel]} dari ${params.peerName ?? params.peer}`,
		impacts: ['Mencatat satu pesan masuk. Isinya data dari luar, bukan perintah.']
	}),
	execute: async (db, params, context) => {
		const peer = normalizePeer(params.channel, params.peer);
		if (!peer)
			throw new ActionError(`Alamat tidak valid untuk kanal ${channelKindLabels[params.channel]}`);
		const result = await appendMessage(db, context, {
			channel: params.channel,
			peer,
			peerName: params.peerName,
			direction: 'masuk',
			body: params.body,
			source: 'webhook',
			externalId: params.externalId,
			occurredAt: params.occurredAt ? new Date(params.occurredAt) : null
		});
		return {
			entityType: 'crm_conversation',
			entityId: result.conversationId,
			before: null,
			after: { messageId: result.messageId, duplicate: result.duplicate }
		};
	}
});

const conversationSetStatus = define({
	type: 'crm_conversation.set_status',
	risk: 'R1',
	schema: z
		.object({
			conversationId: z.uuid(),
			version: z.number().int().min(1),
			status: z.enum(conversationStatuses)
		})
		.strict(),
	baseTargets: (params) => [{ table: 'crm_conversations', id: params.conversationId }],
	describe: (params) => ({
		summary: `Tandai percakapan ${params.status}`,
		impacts: ['Hanya mengubah status percakapan. Pesan masuk berikutnya membukanya lagi.']
	}),
	execute: async (db, params, context) => {
		const [before] = await db
			.select({ status: crmConversations.status, version: crmConversations.version })
			.from(crmConversations)
			.where(
				and(
					eq(crmConversations.workspaceId, context.workspaceId),
					eq(crmConversations.id, params.conversationId)
				)
			)
			.for('update');
		if (!before) throw new ActionError('Percakapan tidak ditemukan');
		if (before.version !== params.version)
			throw new ActionError('Percakapan sudah berubah. Muat ulang lalu coba lagi.');
		await db
			.update(crmConversations)
			.set({
				status: params.status,
				version: sql`${crmConversations.version} + 1`,
				updatedAt: sql`now()`
			})
			.where(
				and(
					eq(crmConversations.workspaceId, context.workspaceId),
					eq(crmConversations.id, params.conversationId)
				)
			);
		return {
			entityType: 'crm_conversation',
			entityId: params.conversationId,
			before: { status: before.status, version: before.version },
			after: { status: params.status, version: before.version + 1 }
		};
	}
});

export const crmActivityActions: ActionDefinition[] = [
	activityAdd,
	taskCreate,
	taskUpdate,
	taskSetStatus,
	tagSet,
	messageLog,
	messageReceive,
	conversationSetStatus
];
