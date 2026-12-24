import { and, eq, or, sql } from 'drizzle-orm';
import {
	extraChannelKinds,
	normalizeChannelValue,
	type ExtraChannelKind,
	type PersonChannel,
	type PersonChannelKind
} from '../contact-channels.js';
import type { Database } from './db/context.js';
import { contactIdentities, contacts } from './db/schema.js';
import type { ActionContext } from './gateway/types.js';

export type ChannelOwner =
	{ contactId: string } | { leadId: string } | { staffId: string } | { supplierId: string };

const ownerTables = {
	contacts: 'contact_id',
	leads: 'lead_id',
	staff_members: 'staff_id',
	suppliers: 'supplier_id'
} as const;

function ownerColumn(owner: ChannelOwner) {
	if ('contactId' in owner) return { column: contactIdentities.contactId, id: owner.contactId };
	if ('leadId' in owner) return { column: contactIdentities.leadId, id: owner.leadId };
	if ('staffId' in owner) return { column: contactIdentities.staffId, id: owner.staffId };
	return { column: contactIdentities.supplierId, id: owner.supplierId };
}

export function splitChannels<T extends Partial<Record<ExtraChannelKind, string | null>>>(
	params: T
) {
	const fields: Record<string, unknown> = { ...params };
	const channels: Partial<Record<ExtraChannelKind, string | null>> = {};
	for (const kind of extraChannelKinds) {
		if (!(kind in fields)) continue;
		channels[kind] = fields[kind] as string | null | undefined;
		delete fields[kind];
	}
	return { fields: fields as Omit<T, ExtraChannelKind>, channels };
}

export async function setPrimaryChannels(
	db: Database,
	context: ActionContext,
	owner: ChannelOwner,
	values: Partial<Record<PersonChannelKind, string | null | undefined>>
) {
	const { column, id } = ownerColumn(owner);
	for (const [kind, raw] of Object.entries(values) as [PersonChannelKind, string | null][]) {
		if (raw === undefined) continue;
		const value = raw === null ? null : normalizeChannelValue(kind, raw);
		await db
			.delete(contactIdentities)
			.where(
				and(
					eq(contactIdentities.workspaceId, context.workspaceId),
					eq(column, id),
					eq(contactIdentities.channel, kind),
					value
						? or(eq(contactIdentities.isPrimary, true), eq(contactIdentities.handle, value))
						: eq(contactIdentities.isPrimary, true)
				)
			);
		if (!value) continue;
		await db.insert(contactIdentities).values({
			workspaceId: context.workspaceId,
			...owner,
			channel: kind,
			handle: value,
			isPrimary: true,
			verified: true,
			createdByType: context.actor.type,
			createdById: context.actor.type === 'system' ? null : context.actor.id,
			createdByProposalId: context.proposalId
		});
	}
}

export function channelsOf(table: keyof typeof ownerTables) {
	const owner = sql.raw(`"${table}"`);
	return sql<PersonChannel[]>`coalesce((
		SELECT json_agg(json_build_object(
			'id', ci.id, 'kind', ci.channel, 'value', ci.handle,
			'primary', ci.is_primary, 'verified', ci.verified
		) ORDER BY ci.is_primary DESC, ci.channel, ci.created_at)
		FROM contact_identities ci
		WHERE ci.workspace_id = ${owner}.workspace_id AND ci.${sql.raw(ownerTables[table])} = ${owner}.id
	), '[]'::json)`;
}

export async function resolveContactAddress(
	db: Database,
	workspaceId: string | null,
	contactId: string,
	kind: 'whatsapp' | 'email',
	channelId?: string
) {
	const [contact] = await db
		.select({
			name: contacts.name,
			phoneE164: contacts.phoneE164,
			email: contacts.email,
			archivedAt: contacts.archivedAt
		})
		.from(contacts)
		.where(
			and(
				workspaceId ? eq(contacts.workspaceId, workspaceId) : undefined,
				eq(contacts.id, contactId)
			)
		);
	if (!contact || contact.archivedAt) return null;
	const [channel] = await db
		.select({ handle: contactIdentities.handle })
		.from(contactIdentities)
		.where(
			and(
				workspaceId ? eq(contactIdentities.workspaceId, workspaceId) : undefined,
				eq(contactIdentities.contactId, contactId),
				eq(contactIdentities.channel, kind),
				channelId ? eq(contactIdentities.id, channelId) : eq(contactIdentities.isPrimary, true)
			)
		);
	const fallback = kind === 'whatsapp' ? contact.phoneE164 : contact.email;
	return { name: contact.name, address: channel?.handle ?? (channelId ? null : fallback) };
}
