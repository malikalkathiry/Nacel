import { and, count, gte, inArray, ne, sql, sum } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import { salesOrders, socialPosts } from '../db/schema.js';
import { listCashAccounts } from '../cash/read.js';
import { pendingApprovalCount } from '../gateway/read.js';
import { SALES_WINDOW_DAYS } from '../../dashboard.js';

export type DashboardSummary = {
	salesOrderCount: number;
	salesTotalIdr: number;
	salesOpenCount: number;
	cashBalanceIdr: number;
	cashAccountCount: number;
	cashUncategorizedCount: number;
	pendingApprovals: number;
	scheduledPostCount: number;
	draftPostCount: number;
};

export async function dashboardSummary(db: Database, today: string): Promise<DashboardSummary> {
	const since = sql`(${today}::date - ${SALES_WINDOW_DAYS - 1}::int)`;
	const [sales, open, accounts, pendingApprovals, posts] = await Promise.all([
		db
			.select({ orders: count(), total: sum(salesOrders.totalIdr) })
			.from(salesOrders)
			.where(and(gte(salesOrders.orderedOn, since), ne(salesOrders.status, 'dibatalkan'))),
		db
			.select({ orders: count() })
			.from(salesOrders)
			.where(inArray(salesOrders.status, ['menunggu', 'diproses', 'ditahan'])),
		listCashAccounts(db),
		pendingApprovalCount(db),
		db
			.select({ status: socialPosts.status, posts: count() })
			.from(socialPosts)
			.where(inArray(socialPosts.status, ['draf', 'terjadwal']))
			.groupBy(socialPosts.status)
	]);

	const postsOf = (status: string) => posts.find((row) => row.status === status)?.posts ?? 0;
	return {
		salesOrderCount: sales[0]?.orders ?? 0,
		salesTotalIdr: Number(sales[0]?.total ?? 0),
		salesOpenCount: open[0]?.orders ?? 0,
		cashBalanceIdr: accounts.reduce((total, account) => total + account.balanceIdr, 0),
		cashAccountCount: accounts.length,
		cashUncategorizedCount: accounts.reduce(
			(total, account) => total + account.uncategorizedCount,
			0
		),
		pendingApprovals,
		scheduledPostCount: postsOf('terjadwal'),
		draftPostCount: postsOf('draf')
	};
}
