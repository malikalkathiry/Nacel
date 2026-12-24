import { sql } from 'drizzle-orm';
import { withWorkspace } from '../../src/lib/server/db/context.ts';
import { decideAndExecute, submitProposal } from '../../src/lib/server/gateway/service.ts';
import type { useDatabase } from './database.ts';

type Database = ReturnType<typeof useDatabase>;

export async function gatewayTenant(database: Database, label: string) {
	const created = await database.createTenant(label);
	const run = <T>(work: Parameters<typeof withWorkspace<T>>[2]) =>
		withWorkspace(database.app, created, work);
	const gateway = (
		actionType: string,
		params: unknown,
		options: { actor?: 'user' | 'agent'; mode?: 'direct' | 'propose' } = {}
	) =>
		run((db) =>
			submitProposal(
				db,
				{
					workspaceId: created.workspaceId,
					actor:
						options.actor === 'agent'
							? { type: 'agent', id: null }
							: { type: 'user', id: created.userId }
				},
				{
					actionType,
					params,
					idempotencyKey: crypto.randomUUID(),
					mode: options.mode ?? (options.actor === 'agent' ? 'propose' : 'direct')
				}
			)
		);
	const approve = (proposalId: string, payloadHash: string) =>
		decideAndExecute(
			run,
			{ workspaceId: created.workspaceId, actor: { type: 'user', id: created.userId } },
			{ proposalId, decision: 'setuju', payloadHash }
		);
	const create = async (actionType: string, params: unknown) => {
		const outcome = await gateway(actionType, params);
		if (outcome.kind !== 'executed') throw new Error(`${actionType}: ${JSON.stringify(outcome)}`);
		return (outcome.proposal.result as { entityId: string }).entityId;
	};
	const query = async <T extends Record<string, unknown>>(text: string) =>
		(await run((db) => db.execute<T>(sql.raw(text)))).rows;
	return { ...created, run, gateway, approve, create, query };
}
