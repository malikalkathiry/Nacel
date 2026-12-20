import {
	bigint,
	boolean,
	date,
	integer,
	jsonb,
	numeric,
	pgTable,
	pgView,
	primaryKey,
	text,
	time,
	timestamp,
	uuid
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
	id: uuid('id').primaryKey().defaultRandom(),
	email: text('email').notNull(),
	emailVerified: boolean('email_verified').notNull().default(false),
	name: text('name'),
	isDemo: boolean('is_demo').notNull().default(false),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

export const workspaces = pgTable('workspaces', {
	id: uuid('id').primaryKey().defaultRandom(),
	name: text('name').notNull(),
	slug: text('slug').notNull(),
	category: text('category'),
	timezone: text('timezone').notNull().default('Asia/Jakarta'),
	currency: text('currency').notNull().default('IDR'),
	locale: text('locale').notNull().default('id-ID'),
	isDemo: boolean('is_demo').notNull().default(false),
	agentPaused: boolean('agent_paused').notNull().default(false),
	agentPausedAt: timestamp('agent_paused_at', { withTimezone: true }),
	archivedAt: timestamp('archived_at', { withTimezone: true }),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

export const workspaceMembers = pgTable(
	'workspace_members',
	{
		workspaceId: uuid('workspace_id').notNull(),
		userId: uuid('user_id').notNull(),
		role: text('role').notNull().default('owner'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.userId] })]
);

export const organizations = pgTable(
	'organizations',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		name: text('name').notNull(),
		industry: text('industry'),
		website: text('website'),
		notes: text('notes'),
		archivedAt: timestamp('archived_at', { withTimezone: true }),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const contacts = pgTable(
	'contacts',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		name: text('name').notNull(),
		businessName: text('business_name'),
		phoneE164: text('phone_e164'),
		email: text('email'),
		source: text('source'),
		notes: text('notes'),
		organizationId: uuid('organization_id'),
		archivedAt: timestamp('archived_at', { withTimezone: true }),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const leads = pgTable(
	'leads',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		name: text('name').notNull(),
		businessName: text('business_name'),
		phoneE164: text('phone_e164'),
		email: text('email'),
		source: text('source'),
		notes: text('notes'),
		status: text('status').notNull().default('baru'),
		convertedContactId: uuid('converted_contact_id'),
		convertedDealId: uuid('converted_deal_id'),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const deals = pgTable(
	'deals',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		title: text('title').notNull(),
		contactId: uuid('contact_id'),
		organizationId: uuid('organization_id'),
		stage: text('stage').notNull().default('kualifikasi'),
		valueIdr: bigint('value_idr', { mode: 'number' }),
		lostReason: text('lost_reason'),
		expectedCloseDate: date('expected_close_date'),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const staffMembers = pgTable(
	'staff_members',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		name: text('name').notNull(),
		phoneE164: text('phone_e164'),
		roleTitle: text('role_title'),
		notes: text('notes'),
		archivedAt: timestamp('archived_at', { withTimezone: true }),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const shiftTypes = pgTable(
	'shift_types',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		name: text('name').notNull(),
		startTime: time('start_time').notNull(),
		endTime: time('end_time').notNull(),
		archivedAt: timestamp('archived_at', { withTimezone: true }),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const shiftAssignments = pgTable(
	'shift_assignments',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		staffId: uuid('staff_id').notNull(),
		shiftTypeId: uuid('shift_type_id').notNull(),
		workDate: date('work_date').notNull(),
		startTime: time('start_time').notNull(),
		endTime: time('end_time').notNull(),
		status: text('status').notNull().default('draf'),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const products = pgTable(
	'products',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		sku: text('sku'),
		name: text('name').notNull(),
		unit: text('unit').notNull().default('pcs'),
		minStock: numeric('min_stock', { precision: 14, scale: 3 }).notNull().default('0'),
		reorderQty: numeric('reorder_qty', { precision: 14, scale: 3 }).notNull().default('0'),
		sellPriceIdr: bigint('sell_price_idr', { mode: 'number' }),
		status: text('status').notNull().default('aktif'),
		archivedAt: timestamp('archived_at', { withTimezone: true }),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const suppliers = pgTable(
	'suppliers',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		name: text('name').notNull(),
		phoneE164: text('phone_e164'),
		email: text('email'),
		address: text('address'),
		leadTimeDays: integer('lead_time_days'),
		notes: text('notes'),
		archivedAt: timestamp('archived_at', { withTimezone: true }),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const supplierPrices = pgTable(
	'supplier_prices',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		supplierId: uuid('supplier_id').notNull(),
		productId: uuid('product_id').notNull(),
		unitPriceIdr: bigint('unit_price_idr', { mode: 'number' }).notNull(),
		minQty: numeric('min_qty', { precision: 14, scale: 3 }).notNull().default('1'),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const purchaseOrders = pgTable(
	'purchase_orders',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		seq: integer('seq').notNull(),
		number: text('number').notNull(),
		supplierId: uuid('supplier_id').notNull(),
		status: text('status').notNull().default('draf'),
		totalIdr: bigint('total_idr', { mode: 'number' }).notNull(),
		expectedOn: date('expected_on'),
		note: text('note'),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const purchaseOrderLines = pgTable(
	'purchase_order_lines',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		poId: uuid('po_id').notNull(),
		productId: uuid('product_id').notNull(),
		qty: numeric('qty', { precision: 14, scale: 3 }).notNull(),
		unitPriceIdr: bigint('unit_price_idr', { mode: 'number' }).notNull(),
		receivedQty: numeric('received_qty', { precision: 14, scale: 3 }).notNull().default('0')
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const stockLocations = pgTable(
	'stock_locations',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		parentId: uuid('parent_id'),
		name: text('name').notNull(),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const stockMovements = pgTable(
	'stock_movements',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		productId: uuid('product_id').notNull(),
		qtyDelta: numeric('qty_delta', { precision: 14, scale: 3 }).notNull(),
		reason: text('reason').notNull(),
		sourceKey: text('source_key'),
		note: text('note'),
		locationId: uuid('location_id'),
		batch: text('batch'),
		poLineId: uuid('po_line_id'),
		expiresOn: date('expires_on'),
		occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const stockBatches = pgView('stock_batches', {
	workspaceId: uuid('workspace_id').notNull(),
	productId: uuid('product_id').notNull(),
	locationId: uuid('location_id'),
	batch: text('batch'),
	expiresOn: date('expires_on'),
	quantityOnHand: numeric('quantity_on_hand')
}).existing();

export const stockLevels = pgView('stock_levels', {
	workspaceId: uuid('workspace_id').notNull(),
	productId: uuid('product_id').notNull(),
	quantityOnHand: numeric('quantity_on_hand')
}).existing();

export const auditEvents = pgTable(
	'audit_events',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		seq: bigint('seq', { mode: 'number' }).notNull(),
		occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
		actorType: text('actor_type').notNull(),
		actorId: uuid('actor_id'),
		eventType: text('event_type').notNull(),
		entityType: text('entity_type'),
		entityId: uuid('entity_id'),
		proposalId: uuid('proposal_id'),
		before: jsonb('before'),
		after: jsonb('after'),
		prevHash: text('prev_hash'),
		hash: text('hash').notNull()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const proposals = pgTable(
	'proposals',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		proposerType: text('proposer_type').notNull(),
		proposerId: uuid('proposer_id'),
		actionType: text('action_type').notNull(),
		riskClass: text('risk_class').notNull(),
		params: jsonb('params').notNull(),
		policyVersion: integer('policy_version').notNull(),
		requestHash: text('request_hash').notNull(),
		payloadHash: text('payload_hash').notNull(),
		baseVersions: jsonb('base_versions').notNull().default({}),
		summary: text('summary').notNull(),
		impacts: jsonb('impacts').notNull().default([]),
		status: text('status').notNull(),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		decidedAt: timestamp('decided_at', { withTimezone: true }),
		decidedBy: uuid('decided_by'),
		approvedPayloadHash: text('approved_payload_hash'),
		decisionReason: text('decision_reason'),
		executedAt: timestamp('executed_at', { withTimezone: true }),
		result: jsonb('result'),
		error: text('error'),
		runId: uuid('run_id'),
		idempotencyKey: text('idempotency_key').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const agentThreads = pgTable(
	'agent_threads',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		userId: uuid('user_id').notNull(),
		title: text('title'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const agentRuns = pgTable(
	'agent_runs',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		threadId: uuid('thread_id').notNull(),
		userId: uuid('user_id').notNull(),
		status: text('status').notNull(),
		toolCallsCount: integer('tool_calls_count').notNull().default(0),
		errorCode: text('error_code'),
		startedAt: timestamp('started_at', { withTimezone: true }),
		finishedAt: timestamp('finished_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const agentMessages = pgTable(
	'agent_messages',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		threadId: uuid('thread_id').notNull(),
		runId: uuid('run_id').notNull(),
		role: text('role').notNull(),
		content: text('content').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const agentEvents = pgTable(
	'agent_events',
	{
		workspaceId: uuid('workspace_id').notNull(),
		runId: uuid('run_id').notNull(),
		seq: integer('seq').notNull(),
		type: text('type').notNull(),
		payload: jsonb('payload').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.runId, table.seq] })]
);

export const posterFiles = pgTable(
	'poster_files',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		kind: text('kind').notNull(),
		mime: text('mime').notNull(),
		name: text('name'),
		sizeBytes: integer('size_bytes').notNull(),
		sha256: text('sha256').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const posters = pgTable(
	'posters',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		title: text('title').notNull(),
		templateKey: text('template_key').notNull(),
		slotValues: jsonb('slot_values').$type<Record<string, unknown>>().notNull(),
		status: text('status').notNull().default('antre'),
		renderFileId: uuid('render_file_id'),
		renderedPrices: jsonb('rendered_prices').$type<Record<string, number>>(),
		errorCode: text('error_code'),
		workerId: text('worker_id'),
		startedAt: timestamp('started_at', { withTimezone: true }),
		approvedBy: uuid('approved_by'),
		approvedAt: timestamp('approved_at', { withTimezone: true }),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);
