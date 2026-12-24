import type { Database } from '../db/context.js';

export type Actor =
	{ type: 'user'; id: string } | { type: 'agent'; id: string | null } | { type: 'system' };

export type RiskClass = 'R1' | 'R2';

export type ProposalStatus =
	| 'menunggu'
	| 'disetujui'
	| 'disetujui_kebijakan'
	| 'ditolak'
	| 'kedaluwarsa'
	| 'digantikan'
	| 'dibatalkan'
	| 'berhasil'
	| 'gagal';

export type ActionContext = { workspaceId: string; actor: Actor; proposalId: string };

export type ActionResult = {
	entityType: string;
	entityId: string;
	before: unknown;
	after: unknown;
};

export type BaseTarget = {
	table:
		| 'products'
		| 'contacts'
		| 'organizations'
		| 'purchase_orders'
		| 'posters'
		| 'deals'
		| 'staff_members'
		| 'shift_types'
		| 'shift_assignments'
		| 'sales_orders'
		| 'sales_import_batches'
		| 'contact_identities'
		| 'channel_listings'
		| 'cash_accounts'
		| 'cash_categories'
		| 'cash_transactions'
		| 'cash_import_batches'
		| 'cash_reconciliations'
		| 'social_channels'
		| 'social_posts'
		| 'crm_tasks'
		| 'crm_conversations'
		| 'marketplace_shops';
	id: string;
};

export type ActionDefinition<Params = unknown> = {
	type: string;
	risk: RiskClass;
	userOnly?: boolean;
	allowSystem?: boolean;
	riskFor?: (params: Params) => RiskClass;
	resolveRisk?: (params: Params, db: Database, actor: Actor) => Promise<RiskClass>;
	parse: (input: unknown) => { success: true; data: Params } | { success: false; fields: string[] };
	describe: (
		params: Params,
		db: Database
	) => { summary: string; impacts: string[] } | Promise<{ summary: string; impacts: string[] }>;
	baseTargets?: (params: Params) => BaseTarget[];
	resolveBaseTargets?: (params: Params, db: Database) => Promise<BaseTarget[]>;
	execute: (db: Database, params: Params, context: ActionContext) => Promise<ActionResult>;
};

export class ActionError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'ActionError';
	}
}

export type RejectionCode =
	| 'unknown_action'
	| 'forbidden_action'
	| 'invalid_params'
	| 'agent_paused'
	| 'idempotency_conflict'
	| 'not_found'
	| 'bad_state'
	| 'hash_mismatch'
	| 'expired'
	| 'stale'
	| 'forbidden';

export type ProposalView = {
	id: string;
	proposerType: string;
	actionType: string;
	riskClass: string;
	summary: string;
	impacts: string[];
	status: ProposalStatus;
	payloadHash: string;
	expiresAt: Date;
	createdAt: Date;
	decidedAt: Date | null;
	decisionReason: string | null;
	executedAt: Date | null;
	result: unknown;
	error: string | null;
};

export type GatewayOutcome =
	| { kind: 'rejected'; code: RejectionCode; message: string; fields?: string[] }
	| { kind: 'pending'; proposal: ProposalView }
	| { kind: 'approved'; proposal: ProposalView }
	| { kind: 'executed'; proposal: ProposalView }
	| { kind: 'failed'; proposal: ProposalView }
	| { kind: 'declined'; proposal: ProposalView };
