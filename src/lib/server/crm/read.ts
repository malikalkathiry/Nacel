import { and, eq, inArray, isNotNull, sql, type SQL } from 'drizzle-orm';
import type { ConversationStatus, TaskStatus } from '../../crm/activity.js';
import type { Database } from '../db/context.js';
import { channelsOf } from '../channels.js';
import { contacts, crmTagLinks, crmTags, deals, leads } from '../db/schema.js';
import type { ActivityOwner } from './write.js';

export type TimelineItem = {
	source: 'aktivitas' | 'pesan';
	id: string;
	kind: string;
	scope: 'kontak' | 'lead' | 'deal' | null;
	direction: 'masuk' | 'keluar' | null;
	body: string;
	channel: string | null;
	occurredAt: Date;
	createdByType: string | null;
};

type TimelineRow = {
	source: TimelineItem['source'];
	id: string;
	kind: string;
	scope: TimelineItem['scope'];
	direction: TimelineItem['direction'];
	body: string;
	channel: string | null;
	occurred_at: Date;
	created_by_type: string | null;
};

const messageOwnerMatch = (column: string, id: string) => sql`EXISTS (
	SELECT 1 FROM contact_identities ci
	WHERE ci.workspace_id = m.workspace_id AND ci.${sql.raw(column)} = ${id}::uuid
		AND ci.channel = m.channel AND ci.handle = c.peer
)`;

export async function listTimeline(
	db: Database,
	owner: ActivityOwner,
	limit = 60
): Promise<TimelineItem[]> {
	let activityWhere: SQL;
	let messageWhere: SQL | null = null;
	if ('contactId' in owner) {
		activityWhere = sql`a.contact_id = ${owner.contactId}::uuid
			OR a.lead_id IN (SELECT l.id FROM leads l WHERE l.converted_contact_id = ${owner.contactId}::uuid)
			OR a.deal_id IN (SELECT d.id FROM deals d WHERE d.contact_id = ${owner.contactId}::uuid)`;
		messageWhere = messageOwnerMatch('contact_id', owner.contactId);
	} else if ('leadId' in owner) {
		activityWhere = sql`a.lead_id = ${owner.leadId}::uuid`;
		messageWhere = messageOwnerMatch('lead_id', owner.leadId);
	} else {
		activityWhere = sql`a.deal_id = ${owner.dealId}::uuid`;
	}
	const messages = messageWhere
		? sql`UNION ALL
			SELECT 'pesan', m.id, 'pesan', NULL::text, m.direction, m.body, m.channel, m.occurred_at, m.created_by_type
			FROM crm_messages m JOIN crm_conversations c
				ON c.workspace_id = m.workspace_id AND c.id = m.conversation_id
			WHERE ${messageWhere}`
		: sql``;
	const result = await db.execute<TimelineRow>(sql`
		SELECT * FROM (
			SELECT 'aktivitas' AS source, a.id, a.kind,
				CASE WHEN a.deal_id IS NOT NULL THEN 'deal' WHEN a.lead_id IS NOT NULL THEN 'lead' ELSE 'kontak' END AS scope,
				a.direction, a.body, NULL::text AS channel, a.occurred_at, a.created_by_type
			FROM crm_activities a WHERE ${activityWhere}
			${messages}
		) t ORDER BY occurred_at DESC, id LIMIT ${limit}
	`);
	return result.rows.map((row) => ({
		source: row.source,
		id: row.id,
		kind: row.kind,
		scope: row.scope,
		direction: row.direction,
		body: row.body,
		channel: row.channel,
		occurredAt: row.occurred_at,
		createdByType: row.created_by_type
	}));
}

export type TaskItem = {
	id: string;
	title: string;
	notes: string | null;
	dueDate: string | null;
	priority: string;
	status: TaskStatus;
	contactId: string | null;
	leadId: string | null;
	dealId: string | null;
	ownerName: string | null;
	overdue: boolean;
	version: number;
};

type TaskRow = {
	id: string;
	title: string;
	notes: string | null;
	due_date: string | null;
	priority: string;
	status: TaskStatus;
	contact_id: string | null;
	lead_id: string | null;
	deal_id: string | null;
	owner_name: string | null;
	overdue: boolean;
	version: number;
};

export async function listTasks(
	db: Database,
	options: { status?: TaskStatus; overdue?: boolean; owner?: ActivityOwner; limit?: number } = {}
): Promise<TaskItem[]> {
	const filters: SQL[] = [];
	if (options.status) filters.push(sql`t.status = ${options.status}`);
	if (options.overdue) filters.push(sql`t.status = 'terbuka' AND t.due_date < workspace_today()`);
	if (options.owner) {
		const owner = options.owner;
		filters.push(
			'contactId' in owner
				? sql`(t.contact_id = ${owner.contactId}::uuid
					OR t.lead_id IN (SELECT l.id FROM leads l WHERE l.converted_contact_id = ${owner.contactId}::uuid)
					OR t.deal_id IN (SELECT d.id FROM deals d WHERE d.contact_id = ${owner.contactId}::uuid))`
				: 'leadId' in owner
					? sql`t.lead_id = ${owner.leadId}::uuid`
					: sql`t.deal_id = ${owner.dealId}::uuid`
		);
	}
	const where = filters.length ? sql`WHERE ${sql.join(filters, sql` AND `)}` : sql``;
	const result = await db.execute<TaskRow>(sql`
		SELECT t.id, t.title, t.notes, t.due_date::text AS due_date, t.priority, t.status,
			t.contact_id, t.lead_id, t.deal_id, t.version,
			COALESCE(c.name, l.name, d.title) AS owner_name,
			(t.status = 'terbuka' AND t.due_date < workspace_today()) AS overdue
		FROM crm_tasks t
		LEFT JOIN contacts c ON c.workspace_id = t.workspace_id AND c.id = t.contact_id
		LEFT JOIN leads l ON l.workspace_id = t.workspace_id AND l.id = t.lead_id
		LEFT JOIN deals d ON d.workspace_id = t.workspace_id AND d.id = t.deal_id
		${where}
		ORDER BY (t.status = 'terbuka') DESC, t.due_date NULLS LAST, t.created_at DESC
		LIMIT ${options.limit ?? 100}
	`);
	return result.rows.map((row) => ({
		id: row.id,
		title: row.title,
		notes: row.notes,
		dueDate: row.due_date,
		priority: row.priority,
		status: row.status,
		contactId: row.contact_id,
		leadId: row.lead_id,
		dealId: row.deal_id,
		ownerName: row.owner_name,
		overdue: row.overdue,
		version: row.version
	}));
}

export async function taskCounts(db: Database) {
	const result = await db.execute<{ open: number; overdue: number; due_today: number }>(sql`
		SELECT count(*) FILTER (WHERE status = 'terbuka')::int AS open,
			count(*) FILTER (WHERE status = 'terbuka' AND due_date < workspace_today())::int AS overdue,
			count(*) FILTER (WHERE status = 'terbuka' AND due_date = workspace_today())::int AS due_today
		FROM crm_tasks
	`);
	const row = result.rows[0];
	return { open: row.open, overdue: row.overdue, dueToday: row.due_today };
}

export type ConversationItem = {
	id: string;
	channel: string;
	peer: string;
	peerName: string | null;
	status: ConversationStatus;
	lastMessageAt: Date;
	lastDirection: 'masuk' | 'keluar';
	lastBody: string | null;
	needsReply: boolean;
	contactId: string | null;
	contactName: string | null;
	leadId: string | null;
	leadName: string | null;
	version: number;
};

type ConversationRow = {
	id: string;
	channel: string;
	peer: string;
	peer_name: string | null;
	status: ConversationStatus;
	last_message_at: Date;
	last_direction: 'masuk' | 'keluar';
	last_body: string | null;
	needs_reply: boolean;
	contact_id: string | null;
	contact_name: string | null;
	lead_id: string | null;
	lead_name: string | null;
	version: number;
};

const conversationSelect = sql`
	SELECT c.id, c.channel, c.peer, c.peer_name, c.status, c.last_message_at, c.last_direction, c.version,
		(c.status = 'terbuka' AND c.last_direction = 'masuk') AS needs_reply,
		(SELECT m.body FROM crm_messages m WHERE m.workspace_id = c.workspace_id AND m.conversation_id = c.id
			ORDER BY m.occurred_at DESC LIMIT 1) AS last_body,
		ct.id AS contact_id, ct.name AS contact_name, ld.id AS lead_id, ld.name AS lead_name
	FROM crm_conversations c
	LEFT JOIN LATERAL (
		SELECT x.id, x.name FROM contact_identities ci
		JOIN contacts x ON x.workspace_id = ci.workspace_id AND x.id = ci.contact_id AND x.archived_at IS NULL
		WHERE ci.workspace_id = c.workspace_id AND ci.channel = c.channel AND ci.handle = c.peer
		ORDER BY ci.is_primary DESC, ci.created_at LIMIT 1
	) ct ON true
	LEFT JOIN LATERAL (
		SELECT x.id, x.name FROM contact_identities ci
		JOIN leads x ON x.workspace_id = ci.workspace_id AND x.id = ci.lead_id AND x.converted_contact_id IS NULL
		WHERE ci.workspace_id = c.workspace_id AND ci.channel = c.channel AND ci.handle = c.peer
		ORDER BY ci.is_primary DESC, ci.created_at LIMIT 1
	) ld ON ct.id IS NULL`;

function toConversation(row: ConversationRow): ConversationItem {
	return {
		id: row.id,
		channel: row.channel,
		peer: row.peer,
		peerName: row.peer_name,
		status: row.status,
		lastMessageAt: row.last_message_at,
		lastDirection: row.last_direction,
		lastBody: row.last_body,
		needsReply: row.needs_reply,
		contactId: row.contact_id,
		contactName: row.contact_name,
		leadId: row.lead_id,
		leadName: row.lead_name,
		version: row.version
	};
}

export async function listConversations(
	db: Database,
	options: { status?: ConversationStatus; limit?: number } = {}
) {
	const result = await db.execute<ConversationRow>(sql`
		${conversationSelect}
		${options.status ? sql`WHERE c.status = ${options.status}` : sql``}
		ORDER BY (c.status = 'terbuka' AND c.last_direction = 'masuk') DESC, c.last_message_at DESC
		LIMIT ${options.limit ?? 100}
	`);
	return result.rows.map(toConversation);
}

export type ConversationMessage = {
	id: string;
	direction: 'masuk' | 'keluar';
	body: string;
	source: string;
	occurredAt: Date;
};

export async function getConversation(db: Database, conversationId: string, messageLimit = 200) {
	const result = await db.execute<ConversationRow>(sql`
		${conversationSelect} WHERE c.id = ${conversationId}::uuid
	`);
	if (!result.rows[0]) return null;
	const messages = await db.execute<{
		id: string;
		direction: 'masuk' | 'keluar';
		body: string;
		source: string;
		occurred_at: Date;
	}>(sql`
		SELECT id, direction, body, source, occurred_at FROM crm_messages
		WHERE conversation_id = ${conversationId}::uuid
		ORDER BY occurred_at DESC, id LIMIT ${messageLimit}
	`);
	return {
		...toConversation(result.rows[0]),
		messages: messages.rows
			.map((row) => ({
				id: row.id,
				direction: row.direction,
				body: row.body,
				source: row.source,
				occurredAt: row.occurred_at
			}))
			.reverse()
	};
}

export type TagKind = 'contact' | 'lead';

export async function listTags(db: Database) {
	const result = await db.execute<{ name: string; total: number }>(sql`
		SELECT t.name, count(l.id)::int AS total
		FROM crm_tags t JOIN crm_tag_links l ON l.workspace_id = t.workspace_id AND l.tag_id = t.id
		GROUP BY t.id, t.name ORDER BY lower(t.name)
	`);
	return result.rows;
}

export async function tagsByOwner(db: Database, kind: TagKind, ids: string[]) {
	const tags = new Map<string, string[]>();
	if (ids.length === 0) return tags;
	const column = kind === 'contact' ? crmTagLinks.contactId : crmTagLinks.leadId;
	const rows = await db
		.select({ ownerId: column, name: crmTags.name })
		.from(crmTagLinks)
		.innerJoin(
			crmTags,
			and(eq(crmTags.workspaceId, crmTagLinks.workspaceId), eq(crmTags.id, crmTagLinks.tagId))
		)
		.where(and(isNotNull(column), inArray(column, ids)))
		.orderBy(sql`lower(${crmTags.name})`);
	for (const row of rows) tags.set(row.ownerId!, [...(tags.get(row.ownerId!) ?? []), row.name]);
	return tags;
}

export async function ownerIdsWithTag(db: Database, kind: TagKind, name: string) {
	const column = kind === 'contact' ? crmTagLinks.contactId : crmTagLinks.leadId;
	const rows = await db
		.select({ ownerId: column })
		.from(crmTagLinks)
		.innerJoin(
			crmTags,
			and(eq(crmTags.workspaceId, crmTagLinks.workspaceId), eq(crmTags.id, crmTagLinks.tagId))
		)
		.where(and(isNotNull(column), sql`lower(${crmTags.name}) = lower(${name})`));
	return new Set(rows.map((row) => row.ownerId!));
}

export async function getContactDetail(db: Database, contactId: string) {
	const [row] = await db
		.select({
			id: contacts.id,
			name: contacts.name,
			businessName: contacts.businessName,
			phoneE164: contacts.phoneE164,
			email: contacts.email,
			source: contacts.source,
			notes: contacts.notes,
			archivedAt: contacts.archivedAt,
			channels: channelsOf('contacts')
		})
		.from(contacts)
		.where(eq(contacts.id, contactId));
	return row ?? null;
}

export async function getLeadDetail(db: Database, leadId: string) {
	const [row] = await db
		.select({
			id: leads.id,
			name: leads.name,
			businessName: leads.businessName,
			email: leads.email,
			source: leads.source,
			status: leads.status,
			notes: leads.notes,
			convertedContactId: leads.convertedContactId,
			channels: channelsOf('leads')
		})
		.from(leads)
		.where(eq(leads.id, leadId));
	return row ?? null;
}

export async function getDealDetail(db: Database, dealId: string) {
	const [row] = await db
		.select({
			id: deals.id,
			title: deals.title,
			stage: deals.stage,
			valueIdr: deals.valueIdr,
			expectedCloseDate: deals.expectedCloseDate,
			lostReason: deals.lostReason,
			contactId: deals.contactId,
			contactName: sql<
				string | null
			>`(SELECT c.name FROM contacts c WHERE c.workspace_id = ${deals.workspaceId} AND c.id = ${deals.contactId})`
		})
		.from(deals)
		.where(eq(deals.id, dealId));
	return row ?? null;
}

export async function crmAttentionCounts(db: Database) {
	const result = await db.execute<{ tasks: number; new_leads: number; replies: number }>(sql`
		SELECT
			(SELECT count(*)::int FROM crm_tasks WHERE status = 'terbuka') AS tasks,
			(SELECT count(*)::int FROM leads WHERE status = 'baru' AND converted_contact_id IS NULL) AS new_leads,
			(SELECT count(*)::int FROM crm_conversations WHERE status = 'terbuka' AND last_direction = 'masuk') AS replies
	`);
	const row = result.rows[0];
	return { tasks: row.tasks, newLeads: row.new_leads, replies: row.replies };
}
