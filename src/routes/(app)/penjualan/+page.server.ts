import { salesChannels, salesOrderStatuses } from '#lib/sales/orders.js';
import { config } from '#lib/server/config.js';
import { marketplaceOverview } from '#lib/server/marketplace/read.js';
import { listSalesOrdersPage } from '#lib/server/sales/read.js';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ locals, url }) => {
	const query = url.searchParams.get('q')?.trim().slice(0, 80) ?? '';
	const rawChannel = url.searchParams.get('kanal') ?? 'semua';
	const channel = (salesChannels as readonly string[]).includes(rawChannel) ? rawChannel : 'semua';
	const rawStatus = url.searchParams.get('status') ?? 'semua';
	const status = (salesOrderStatuses as readonly string[]).includes(rawStatus)
		? rawStatus
		: 'semua';
	const page = await locals.withWorkspace((db) =>
		listSalesOrdersPage(db, {
			query,
			channel: channel === 'semua' ? undefined : channel,
			status: status === 'semua' ? undefined : status
		})
	);
	const marketplace = await locals.withWorkspace((db) =>
		marketplaceOverview(db, config.marketplaceEnv)
	);
	return { ...page, query, channel, status, marketplace };
};
