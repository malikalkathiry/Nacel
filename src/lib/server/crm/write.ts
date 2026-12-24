import { and, eq, sql } from 'drizzle-orm';
import type { ActivityKind, MessageDirection } from '../../crm/activity.js';
import type { ChannelKind } from '../../contact-channels.js';
import type { Database } from '../db/context.js';
import { crmActivities, crmMessages } from '../db/schema.js';
import { provenance } from '../gateway/actions/shared.js';
import type { ActionContext } from '../gateway/types.js';

export type ActivityOwner = { contactId: string } | { leadId: string } | { dealId: string };

const futureSlackMs = 5 * 60_000;

export async function addActivity(
	db: Database,
	context: ActionContext,
	owner: ActivityOwner,
	input: { kind: ActivityKind; body: string; direction?: MessageDirection }
) {
	await db.insert(crmActivities).values({
		workspaceId: context.workspaceId,
		...owner,
		...input,
		body: input.body.slice(0, 2000),
		...provenance(context)
	});
}

export type AppendMessage = {
	channel: ChannelKind;
	peer: string;
	peerName?: string | null;
	direction: MessageDirection;
	body: string;
	source: 'webhook' | 'manual' | 'kirim';
	externalId?: string | null;
	occurredAt?: Date | null;
};

export async function appendMessage(db: Database, context: ActionContext, input: AppendMessage) {
	const existing = input.externalId
		? await db
				.select({ id: crmMessages.id, conversationId: crmMessages.conversationId })
				.from(crmMessages)
				.where(
					and(
						eq(crmMessages.workspaceId, context.workspaceId),
						eq(crmMessages.channel, input.channel),
						eq(crmMessages.externalId, input.externalId)
					)
				)
		: [];
	if (existing[0]) {
		return {
			duplicate: true,
			conversationId: existing[0].conversationId,
			messageId: existing[0].id
		};
	}
	const now = new Date();
	const at =
		input.occurredAt && input.occurredAt.getTime() <= now.getTime() + futureSlackMs
			? input.occurredAt
			: now;
	const conversation = await db.execute<{ id: string }>(sql`
		INSERT INTO crm_conversations (workspace_id, channel, peer, peer_name, last_message_at, last_direction)
		VALUES (${context.workspaceId}, ${input.channel}, ${input.peer}, ${input.peerName ?? null},
			${at.toISOString()}::timestamptz, ${input.direction})
		ON CONFLICT (workspace_id, channel, peer) DO UPDATE SET
			peer_name = COALESCE(EXCLUDED.peer_name, crm_conversations.peer_name),
			last_direction = CASE WHEN EXCLUDED.last_message_at >= crm_conversations.last_message_at
				THEN EXCLUDED.last_direction ELSE crm_conversations.last_direction END,
			last_message_at = GREATEST(crm_conversations.last_message_at, EXCLUDED.last_message_at),
			status = CASE WHEN EXCLUDED.last_direction = 'masuk' THEN 'terbuka' ELSE crm_conversations.status END,
			version = crm_conversations.version + 1,
			updated_at = now()
		RETURNING id
	`);
	const conversationId = conversation.rows[0].id;
	const [message] = await db
		.insert(crmMessages)
		.values({
			workspaceId: context.workspaceId,
			conversationId,
			channel: input.channel,
			direction: input.direction,
			body: input.body,
			source: input.source,
			externalId: input.externalId ?? null,
			occurredAt: at,
			...provenance(context)
		})
		.onConflictDoNothing()
		.returning({ id: crmMessages.id });
	return { duplicate: !message, conversationId, messageId: message?.id ?? null };
}
