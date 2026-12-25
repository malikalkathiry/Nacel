import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { contactSources } from '../../../contact-channels.js';
import type { Database } from '../../db/context.js';
import { stockLocations } from '../../db/schema.js';
import { ActionError, type ActionContext, type ActionDefinition } from '../types.js';

export { formatRupiah as rupiah } from '../../../format.js';

export const text = (max: number) => z.string().trim().min(1).max(max);
export const optionalText = (max: number) => z.string().trim().min(1).max(max).optional();
export const nullableText = (max: number) => text(max).nullable().optional();
const numberAsText = (value: unknown) => (typeof value === 'number' ? String(value) : value);
export const quantity = z.preprocess(numberAsText, z.string().regex(/^\d{1,11}(\.\d{1,3})?$/));
export const priceIdr = z.number().int().min(0).max(1_000_000_000_000);
export const signedQuantity = z
	.preprocess(numberAsText, z.string().regex(/^-?\d{1,11}(\.\d{1,3})?$/))
	.refine((value) => Number(value) !== 0);
export const phoneE164 = z.string().regex(/^\+[1-9]\d{6,14}$/);
export const socialHandle = z
	.string()
	.trim()
	.regex(/^@?[A-Za-z0-9._-]{1,60}$/);
export const contactSource = z.enum(contactSources);
export const extraChannelFields = {
	telepon: phoneE164.nullable().optional(),
	instagram: socialHandle.nullable().optional(),
	facebook: socialHandle.nullable().optional(),
	threads: socialHandle.nullable().optional(),
	tiktok: socialHandle.nullable().optional()
};

export function invalidFields(error: z.ZodError) {
	const fieldOf = ({ path }: z.core.$ZodIssue) =>
		typeof path[1] === 'number' && typeof path[2] === 'string' ? path[2] : String(path[0] ?? '');
	const fieldsOf = (issue: z.core.$ZodIssue) =>
		issue.code === 'unrecognized_keys' ? issue.keys : [fieldOf(issue)];
	return [...new Set(error.issues.flatMap(fieldsOf).filter(Boolean))];
}

export function provenance(context: ActionContext) {
	return {
		createdByType: context.actor.type,
		createdById: context.actor.type === 'system' ? null : context.actor.id,
		createdByProposalId: context.proposalId
	};
}

export function define<Params>(definition: {
	type: string;
	risk: 'R1' | 'R2';
	userOnly?: boolean;
	allowSystem?: boolean;
	riskFor?: ActionDefinition<Params>['riskFor'];
	resolveRisk?: ActionDefinition<Params>['resolveRisk'];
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

export async function requireLocation(
	db: Database,
	workspaceId: string,
	locationId?: string | null,
	options: { sellable?: boolean } = {}
) {
	if (!locationId) return;
	const [location] = await db
		.select({ id: stockLocations.id, sellable: stockLocations.sellable })
		.from(stockLocations)
		.where(and(eq(stockLocations.workspaceId, workspaceId), eq(stockLocations.id, locationId)));
	if (!location) throw new ActionError('Lokasi stok tidak ditemukan');
	if (options.sellable && !location.sellable)
		throw new ActionError('Lokasi ini tidak untuk dijual, jadi stoknya tidak bisa dikirim');
}

export async function orderTotal(db: Database, lines: { qty: string; unitPriceIdr: number }[]) {
	const result = await db.execute<{ total: string }>(sql`
		SELECT COALESCE(SUM(ROUND((line->>'qty')::numeric * (line->>'unitPriceIdr')::bigint)), 0)::text AS total
		FROM jsonb_array_elements(${JSON.stringify(lines)}::jsonb) AS line
	`);
	return Number(result.rows[0].total);
}

export function toMillis(value: string | number) {
	return Math.round(Number(value) * 1000);
}

export function fromMillis(value: number) {
	return (value / 1000).toFixed(3).replace(/\.?0+$/, '');
}

export async function bucketBalance(
	db: Database,
	workspaceId: string,
	bucket: { productId: string; locationId?: string | null; batch?: string; expiresOn?: string }
) {
	const result = await db.execute<{ balance: string }>(sql`
		SELECT COALESCE(SUM(qty_delta), 0)::text AS balance
		FROM stock_movements
		WHERE workspace_id = ${workspaceId}
			AND product_id = ${bucket.productId}
			AND location_id IS NOT DISTINCT FROM ${bucket.locationId ?? null}::uuid
			AND batch IS NOT DISTINCT FROM ${bucket.batch ?? null}::text
			AND expires_on IS NOT DISTINCT FROM ${bucket.expiresOn ?? null}::date
	`);
	return toMillis(result.rows[0].balance);
}
