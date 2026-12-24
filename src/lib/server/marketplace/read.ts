import { desc, inArray, sql } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import { marketplaceEvents, marketplaceShops, marketplaceSyncJobs } from '../db/schema.js';
import {
	marketplaceProviders,
	providerLabels,
	providerVerification,
	type MarketplaceProvider,
	type PartnerEnv
} from './types.js';

export type ProviderState = {
	provider: MarketplaceProvider;
	label: string;
	adapter: 'adaptor siap';
	partner: 'butuh pendaftaran partner' | 'kredensial partner terpasang';
	verification: string;
};

export type ShopOverview = {
	id: string;
	provider: MarketplaceProvider;
	externalShopId: string;
	name: string;
	mode: string;
	modeLabel: string;
	syncStock: boolean;
	syncPrice: boolean;
	lastPolledAt: Date | null;
	jobs: Record<string, number>;
	events: Record<string, number>;
};

export type MarketplaceOverview = {
	providers: ProviderState[];
	shops: ShopOverview[];
	problems: {
		id: string;
		shopId: string;
		status: string;
		externalOrderId: string | null;
		error: string | null;
		receivedAt: Date;
	}[];
};

const modeLabels: Record<string, string> = {
	simulasi: 'Simulasi: belum tersambung',
	tersambung: 'Tersambung',
	perlu_sambung_ulang: 'Perlu sambung ulang'
};

export const partnerConfigured = (provider: MarketplaceProvider, env: PartnerEnv) =>
	provider === 'shopee'
		? Boolean(env.SHOPEE_PARTNER_ID && env.SHOPEE_PARTNER_KEY)
		: Boolean(env.TIKTOK_APP_KEY && env.TIKTOK_APP_SECRET);

export async function marketplaceOverview(
	db: Database,
	env: PartnerEnv
): Promise<MarketplaceOverview> {
	const shops = await db.select().from(marketplaceShops).orderBy(marketplaceShops.createdAt);
	const jobRows = await db
		.select({
			shopId: marketplaceSyncJobs.shopId,
			status: marketplaceSyncJobs.status,
			total: sql<number>`count(*)::int`
		})
		.from(marketplaceSyncJobs)
		.groupBy(marketplaceSyncJobs.shopId, marketplaceSyncJobs.status);
	const eventRows = await db
		.select({
			shopId: marketplaceEvents.shopId,
			status: marketplaceEvents.status,
			total: sql<number>`count(*)::int`
		})
		.from(marketplaceEvents)
		.groupBy(marketplaceEvents.shopId, marketplaceEvents.status);
	const problems = await db
		.select({
			id: marketplaceEvents.id,
			shopId: marketplaceEvents.shopId,
			status: marketplaceEvents.status,
			externalOrderId: marketplaceEvents.externalOrderId,
			error: marketplaceEvents.lastError,
			receivedAt: marketplaceEvents.receivedAt
		})
		.from(marketplaceEvents)
		.where(inArray(marketplaceEvents.status, ['butuh_pemetaan', 'gagal']))
		.orderBy(desc(marketplaceEvents.receivedAt))
		.limit(10);
	const tally = (rows: { shopId: string; status: string; total: number }[], shopId: string) =>
		Object.fromEntries(
			rows.filter((row) => row.shopId === shopId).map((row) => [row.status, row.total])
		);
	return {
		providers: marketplaceProviders.map((provider) => ({
			provider,
			label: providerLabels[provider],
			adapter: 'adaptor siap',
			partner: partnerConfigured(provider, env)
				? 'kredensial partner terpasang'
				: 'butuh pendaftaran partner',
			verification: providerVerification[provider]
		})),
		shops: shops.map((shop) => ({
			id: shop.id,
			provider: shop.provider as MarketplaceProvider,
			externalShopId: shop.externalShopId,
			name: shop.name,
			mode: shop.mode,
			modeLabel: modeLabels[shop.mode] ?? shop.mode,
			syncStock: shop.syncStock,
			syncPrice: shop.syncPrice,
			lastPolledAt: shop.lastPolledAt,
			jobs: tally(jobRows, shop.id),
			events: tally(eventRows, shop.id)
		})),
		problems
	};
}
