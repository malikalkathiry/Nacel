import { and, count, gte, inArray, ne, sql, sum } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import { salesOrders, socialPosts } from '../db/schema.js';
import { listCashAccounts } from '../cash/read.js';
import { pendingApprovalCount } from '../gateway/read.js';
import type { DashboardPeriod } from '../../dashboard.js';

export type DailySales = { date: string; totalIdr: number };

export type DashboardSummary = {
	salesByDay: DailySales[];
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

export async function dashboardSummary(
	db: Database,
	today: string,
	days: DashboardPeriod
): Promise<DashboardSummary> {
	const since = sql`(${today}::date - ${days - 1}::int)`;
	const [sales, daily, open, accounts, pendingApprovals, posts] = await Promise.all([
		db
			.select({ orders: count(), total: sum(salesOrders.totalIdr) })
			.from(salesOrders)
			.where(and(gte(salesOrders.orderedOn, since), ne(salesOrders.status, 'dibatalkan'))),
		db
			.select({
				date: sql<string>`${salesOrders.orderedOn}::text`,
				total: sum(salesOrders.totalIdr)
			})
			.from(salesOrders)
			.where(and(gte(salesOrders.orderedOn, since), ne(salesOrders.status, 'dibatalkan')))
			.groupBy(salesOrders.orderedOn),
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
	const totals = new Map(daily.map((row) => [row.date, Number(row.total ?? 0)]));
	const salesByDay = Array.from({ length: days }, (_, index) => {
		const date = shiftIsoDate(today, index - (days - 1));
		return { date, totalIdr: totals.get(date) ?? 0 };
	});
	return {
		salesByDay,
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

function shiftIsoDate(iso: string, offsetDays: number) {
	const date = new Date(`${iso}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + offsetDays);
	return date.toISOString().slice(0, 10);
}
