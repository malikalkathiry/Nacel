import { sql } from 'drizzle-orm';
import {
	bigint,
	boolean,
	customType,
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
import type { StudioScene } from '../../studio/scene.js';

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
	dataType() {
		return 'bytea';
	}
});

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
		email: text('email'),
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
		sellable: boolean('sellable').notNull().default(true),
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
		soLineId: uuid('so_line_id'),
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

export const stockCommitted = pgView('stock_committed', {
	workspaceId: uuid('workspace_id').notNull(),
	productId: uuid('product_id').notNull(),
	quantityCommitted: numeric('quantity_committed')
}).existing();

export const stockAvailable = pgView('stock_available', {
	workspaceId: uuid('workspace_id').notNull(),
	productId: uuid('product_id').notNull(),
	quantitySellable: numeric('quantity_sellable').notNull(),
	quantityCommitted: numeric('quantity_committed').notNull(),
	quantityAvailable: numeric('quantity_available').notNull()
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
		kind: text('kind').notNull().default('chat'),
		hiddenAt: timestamp('hidden_at', { withTimezone: true }),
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
		automation: boolean('automation').notNull().default(false),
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
		scene: jsonb('scene').$type<StudioScene | null>(),
		status: text('status').notNull().default('antre'),
		renderFileId: uuid('render_file_id'),
		renderedPrices: jsonb('rendered_prices').$type<Record<string, number>>(),
		errorCode: text('error_code'),
		workerId: text('worker_id'),
		startedAt: timestamp('started_at', { withTimezone: true }),
		revisionOf: uuid('revision_of'),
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

export const salesOrders = pgTable(
	'sales_orders',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		seq: integer('seq').notNull(),
		number: text('number').notNull(),
		channel: text('channel').notNull(),
		externalRef: text('external_ref'),
		contactId: uuid('contact_id'),
		buyerName: text('buyer_name').notNull(),
		buyerPhone: text('buyer_phone'),
		buyerHandle: text('buyer_handle'),
		buyerHandleKind: text('buyer_handle_kind'),
		buyerCensored: boolean('buyer_censored').notNull().default(false),
		status: text('status').notNull().default('menunggu'),
		totalIdr: bigint('total_idr', { mode: 'number' }).notNull(),
		orderedOn: date('ordered_on')
			.notNull()
			.default(sql`workspace_today()`),
		targetOn: date('target_on'),
		note: text('note'),
		importBatchId: uuid('import_batch_id'),
		courier: text('courier'),
		trackingNumber: text('tracking_number'),
		shippedAt: timestamp('shipped_at', { withTimezone: true }),
		marketplaceStatus: text('marketplace_status'),
		marketplaceShopId: uuid('marketplace_shop_id'),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const salesOrderLines = pgTable(
	'sales_order_lines',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		orderId: uuid('order_id').notNull(),
		productId: uuid('product_id').notNull(),
		qty: numeric('qty', { precision: 14, scale: 3 }).notNull(),
		unitPriceIdr: bigint('unit_price_idr', { mode: 'number' }).notNull(),
		shippedQty: numeric('shipped_qty', { precision: 14, scale: 3 }).notNull().default('0'),
		returnedQty: numeric('returned_qty', { precision: 14, scale: 3 }).notNull().default('0'),
		canceledQty: numeric('canceled_qty', { precision: 14, scale: 3 }).notNull().default('0')
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const channelListings = pgTable(
	'channel_listings',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		productId: uuid('product_id').notNull(),
		channel: text('channel').notNull(),
		channelSku: text('channel_sku').notNull(),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const salesImportBatches = pgTable(
	'sales_import_batches',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		channel: text('channel').notNull(),
		fileName: text('file_name').notNull(),
		fileSha256: text('file_sha256').notNull(),
		status: text('status').notNull().default('draf'),
		commitMode: text('commit_mode'),
		totalRows: integer('total_rows').notNull().default(0),
		validRows: integer('valid_rows').notNull().default(0),
		skippedRows: integer('skipped_rows').notNull().default(0),
		errorRows: integer('error_rows').notNull().default(0),
		importedOrders: integer('imported_orders').notNull().default(0),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const salesImportRows = pgTable(
	'sales_import_rows',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		batchId: uuid('batch_id').notNull(),
		rowNo: integer('row_no').notNull(),
		externalRef: text('external_ref'),
		orderedOn: date('ordered_on'),
		buyerName: text('buyer_name'),
		buyerPhone: text('buyer_phone'),
		buyerHandle: text('buyer_handle'),
		buyerCensored: boolean('buyer_censored').notNull().default(false),
		skuRaw: text('sku_raw'),
		productNameRaw: text('product_name_raw'),
		productId: uuid('product_id'),
		qty: numeric('qty', { precision: 14, scale: 3 }),
		unitPriceIdr: bigint('unit_price_idr', { mode: 'number' }),
		marketplaceStatus: text('marketplace_status'),
		rowStatus: text('row_status').notNull(),
		errorReason: text('error_reason')
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const contactIdentities = pgTable(
	'contact_identities',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		contactId: uuid('contact_id'),
		leadId: uuid('lead_id'),
		staffId: uuid('staff_id'),
		supplierId: uuid('supplier_id'),
		channel: text('channel').notNull(),
		handle: text('handle').notNull(),
		verified: boolean('verified').notNull().default(true),
		isPrimary: boolean('is_primary').notNull().default(false),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const cashAccounts = pgTable(
	'cash_accounts',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		name: text('name').notNull(),
		accountType: text('account_type').notNull(),
		accountNumberLast4: text('account_number_last4'),
		openingBalanceIdr: bigint('opening_balance_idr', { mode: 'number' }).notNull().default(0),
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

export const cashCategories = pgTable(
	'cash_categories',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		name: text('name').notNull(),
		kind: text('kind').notNull(),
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

export const cashTransactions = pgTable(
	'cash_transactions',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		seq: integer('seq').notNull(),
		number: text('number').notNull(),
		accountId: uuid('account_id').notNull(),
		categoryId: uuid('category_id'),
		direction: text('direction').notNull(),
		trxKind: text('trx_kind').notNull(),
		amountIdr: bigint('amount_idr', { mode: 'number' }).notNull(),
		trxDate: date('trx_date')
			.notNull()
			.default(sql`workspace_today()`),
		externalRef: text('external_ref'),
		description: text('description').notNull(),
		status: text('status').notNull().default('terbit'),
		matchedTransactionId: uuid('matched_transaction_id'),
		salesOrderId: uuid('sales_order_id'),
		purchaseOrderId: uuid('purchase_order_id'),
		importBatchId: uuid('import_batch_id'),
		dedupKey: text('dedup_key'),
		reconciliationId: uuid('reconciliation_id'),
		reconciledAt: timestamp('reconciled_at', { withTimezone: true }),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const cashAccountBalances = pgView('cash_account_balances', {
	workspaceId: uuid('workspace_id').notNull(),
	accountId: uuid('account_id').notNull(),
	openingBalanceIdr: bigint('opening_balance_idr', { mode: 'number' }).notNull(),
	postedInIdr: bigint('posted_in_idr', { mode: 'number' }).notNull(),
	postedOutIdr: bigint('posted_out_idr', { mode: 'number' }).notNull(),
	balanceIdr: bigint('balance_idr', { mode: 'number' }).notNull(),
	uncategorizedCount: integer('uncategorized_count').notNull()
}).existing();

export const cashImportBatches = pgTable(
	'cash_import_batches',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		accountId: uuid('account_id').notNull(),
		fileName: text('file_name').notNull(),
		fileSha256: text('file_sha256').notNull(),
		status: text('status').notNull().default('draf'),
		totalRows: integer('total_rows').notNull().default(0),
		validRows: integer('valid_rows').notNull().default(0),
		skippedRows: integer('skipped_rows').notNull().default(0),
		errorRows: integer('error_rows').notNull().default(0),
		importedCount: integer('imported_count').notNull().default(0),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const cashImportRows = pgTable(
	'cash_import_rows',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		batchId: uuid('batch_id').notNull(),
		rowNo: integer('row_no').notNull(),
		trxDate: date('trx_date'),
		direction: text('direction'),
		amountIdr: bigint('amount_idr', { mode: 'number' }),
		externalRef: text('external_ref'),
		description: text('description'),
		dedupKey: text('dedup_key'),
		rowStatus: text('row_status').notNull(),
		errorReason: text('error_reason')
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const cashReconciliations = pgTable(
	'cash_reconciliations',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		accountId: uuid('account_id').notNull(),
		periodStart: date('period_start').notNull(),
		periodEnd: date('period_end').notNull(),
		statementEndingBalanceIdr: bigint('statement_ending_balance_idr', { mode: 'number' }).notNull(),
		bookEndingBalanceIdr: bigint('book_ending_balance_idr', { mode: 'number' }),
		status: text('status').notNull().default('draf'),
		completedAt: timestamp('completed_at', { withTimezone: true }),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const cashReconciliationItems = pgTable(
	'cash_reconciliation_items',
	{
		workspaceId: uuid('workspace_id').notNull(),
		reconciliationId: uuid('reconciliation_id').notNull(),
		transactionId: uuid('transaction_id').notNull(),
		accountId: uuid('account_id').notNull()
	},
	(table) => [
		primaryKey({ columns: [table.workspaceId, table.reconciliationId, table.transactionId] })
	]
);

export const socialChannels = pgTable(
	'social_channels',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		platform: text('platform').notNull(),
		displayName: text('display_name').notNull(),
		handle: text('handle').notNull(),
		pageName: text('page_name'),
		status: text('status').notNull().default('aktif'),
		note: text('note'),
		externalAccountId: text('external_account_id'),
		externalPageId: text('external_page_id'),
		availablePages:
			jsonb('available_pages').$type<
				Array<{ id: string; name: string; username?: string | null }>
			>(),
		tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),
		oauthConnectedAt: timestamp('oauth_connected_at', { withTimezone: true }),
		oauthScopes: text('oauth_scopes'),
		monitorComments: boolean('monitor_comments').notNull().default(false),
		monitorMentions: boolean('monitor_mentions').notNull().default(false),
		monitorWeeklyInsights: boolean('monitor_weekly_insights').notNull().default(false),
		allowSchedulePosts: boolean('allow_schedule_posts').notNull().default(true),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const socialPosts = pgTable(
	'social_posts',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		title: text('title').notNull(),
		caption: text('caption').notNull(),
		posterId: uuid('poster_id'),
		scheduledAt: timestamp('scheduled_at', { withTimezone: true }),
		status: text('status').notNull().default('draf'),
		errorReason: text('error_reason'),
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

export const socialPostTargets = pgTable(
	'social_post_targets',
	{
		workspaceId: uuid('workspace_id').notNull(),
		postId: uuid('post_id').notNull(),
		channelId: uuid('channel_id').notNull(),
		status: text('status').notNull().default('menunggu'),
		externalId: text('external_id'),
		providerPostId: text('provider_post_id'),
		errorReason: text('error_reason'),
		publishedAt: timestamp('published_at', { withTimezone: true })
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.postId, table.channelId] })]
);

export const socialPostMetrics = pgTable(
	'social_post_metrics',
	{
		workspaceId: uuid('workspace_id').notNull(),
		postId: uuid('post_id').notNull(),
		channelId: uuid('channel_id').notNull(),
		metricDate: date('metric_date').notNull(),
		likes: bigint('likes', { mode: 'number' }),
		comments: bigint('comments', { mode: 'number' }),
		shares: bigint('shares', { mode: 'number' }),
		views: bigint('views', { mode: 'number' }),
		reach: bigint('reach', { mode: 'number' }),
		source: text('source').notNull(),
		fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		primaryKey({
			columns: [table.workspaceId, table.postId, table.channelId, table.metricDate]
		})
	]
);

export const socialChannelMetrics = pgTable(
	'social_channel_metrics',
	{
		workspaceId: uuid('workspace_id').notNull(),
		channelId: uuid('channel_id').notNull(),
		metricDate: date('metric_date').notNull(),
		status: text('status').notNull(),
		reason: text('reason'),
		followers: bigint('followers', { mode: 'number' }),
		source: text('source').notNull(),
		fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.channelId, table.metricDate] })]
);

export const workspaceSecrets = pgTable(
	'workspace_secrets',
	{
		workspaceId: uuid('workspace_id').notNull(),
		kind: text('kind').notNull(),
		label: text('label'),
		ciphertext: bytea('ciphertext').notNull(),
		nonce: bytea('nonce').notNull(),
		keyVersion: integer('key_version').notNull().default(1),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		rotatedAt: timestamp('rotated_at', { withTimezone: true })
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.kind] })]
);

export const socialOauthStates = pgTable(
	'social_oauth_states',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		userId: uuid('user_id').notNull(),
		sessionId: uuid('session_id').notNull(),
		platform: text('platform').notNull(),
		channelId: uuid('channel_id'),
		stateHash: text('state_hash').notNull(),
		verifierCiphertext: bytea('verifier_ciphertext'),
		verifierNonce: bytea('verifier_nonce'),
		verifierKeyVersion: integer('verifier_key_version'),
		codeHash: text('code_hash'),
		redirectUri: text('redirect_uri').notNull(),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		consumedAt: timestamp('consumed_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const automationSettings = pgTable('automation_settings', {
	workspaceId: uuid('workspace_id').primaryKey(),
	lowStock: boolean('low_stock').notNull().default(false),
	newOrder: boolean('new_order').notNull().default(false),
	newLead: boolean('new_lead').notNull().default(false),
	postFailed: boolean('post_failed').notNull().default(false),
	dailyDigest: boolean('daily_digest').notNull().default(false),
	weeklyDigest: boolean('weekly_digest').notNull().default(false),
	digestHour: integer('digest_hour').notNull().default(7),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
});

export const crmActivities = pgTable(
	'crm_activities',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		contactId: uuid('contact_id'),
		leadId: uuid('lead_id'),
		dealId: uuid('deal_id'),
		kind: text('kind').notNull(),
		direction: text('direction'),
		body: text('body').notNull(),
		occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const crmTasks = pgTable(
	'crm_tasks',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		title: text('title').notNull(),
		notes: text('notes'),
		dueDate: date('due_date'),
		priority: text('priority').notNull().default('sedang'),
		status: text('status').notNull().default('terbuka'),
		completedAt: timestamp('completed_at', { withTimezone: true }),
		contactId: uuid('contact_id'),
		leadId: uuid('lead_id'),
		dealId: uuid('deal_id'),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const crmTags = pgTable(
	'crm_tags',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		name: text('name').notNull(),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const crmTagLinks = pgTable(
	'crm_tag_links',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		tagId: uuid('tag_id').notNull(),
		contactId: uuid('contact_id'),
		leadId: uuid('lead_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const crmConversations = pgTable(
	'crm_conversations',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		channel: text('channel').notNull(),
		peer: text('peer').notNull(),
		peerName: text('peer_name'),
		status: text('status').notNull().default('terbuka'),
		lastMessageAt: timestamp('last_message_at', { withTimezone: true }).notNull().defaultNow(),
		lastDirection: text('last_direction').notNull(),
		version: integer('version').notNull().default(1),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const marketplaceShops = pgTable(
	'marketplace_shops',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		provider: text('provider').notNull(),
		externalShopId: text('external_shop_id').notNull(),
		name: text('name').notNull(),
		mode: text('mode').notNull().default('simulasi'),
		syncStock: boolean('sync_stock').notNull().default(false),
		syncPrice: boolean('sync_price').notNull().default(false),
		lastPolledAt: timestamp('last_polled_at', { withTimezone: true }),
		version: integer('version').notNull().default(1),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const crmMessages = pgTable(
	'crm_messages',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		conversationId: uuid('conversation_id').notNull(),
		channel: text('channel').notNull(),
		direction: text('direction').notNull(),
		body: text('body').notNull(),
		source: text('source').notNull(),
		externalId: text('external_id'),
		occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
		createdByType: text('created_by_type'),
		createdById: uuid('created_by_id'),
		createdByProposalId: uuid('created_by_proposal_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const marketplaceItems = pgTable(
	'marketplace_items',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		shopId: uuid('shop_id').notNull(),
		productId: uuid('product_id').notNull(),
		externalItemId: text('external_item_id').notNull(),
		externalModelId: text('external_model_id').notNull().default('0'),
		source: text('source').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const marketplaceEvents = pgTable(
	'marketplace_events',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		shopId: uuid('shop_id').notNull(),
		eventKey: text('event_key').notNull(),
		source: text('source').notNull(),
		kind: text('kind').notNull(),
		externalOrderId: text('external_order_id'),
		payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
		status: text('status').notNull().default('menunggu'),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
		lastError: text('last_error'),
		orderId: uuid('order_id'),
		receivedAt: timestamp('received_at', { withTimezone: true }).notNull().defaultNow(),
		processedAt: timestamp('processed_at', { withTimezone: true })
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const marketplaceSyncJobs = pgTable(
	'marketplace_sync_jobs',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		shopId: uuid('shop_id').notNull(),
		productId: uuid('product_id').notNull(),
		kind: text('kind').notNull(),
		status: text('status').notNull().default('menunggu'),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
		startedAt: timestamp('started_at', { withTimezone: true }),
		lastError: text('last_error'),
		sentValue: numeric('sent_value', { precision: 14, scale: 3 }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		finishedAt: timestamp('finished_at', { withTimezone: true })
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);

export const marketplaceTrackingEvents = pgTable(
	'marketplace_tracking_events',
	{
		id: uuid('id').notNull().defaultRandom(),
		workspaceId: uuid('workspace_id').notNull(),
		orderId: uuid('order_id').notNull(),
		shopId: uuid('shop_id').notNull(),
		dedupKey: text('dedup_key').notNull(),
		trackingNumber: text('tracking_number'),
		courier: text('courier'),
		status: text('status'),
		occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull().defaultNow(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [primaryKey({ columns: [table.workspaceId, table.id] })]
);
