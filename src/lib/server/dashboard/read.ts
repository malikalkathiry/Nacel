import { and, count, eq, gte, inArray, isNull, lte, notInArray, ne, sql, sum } from 'drizzle-orm';
import type { Database } from '../db/context.js';
import {
	contacts,
	deals,
	leads,
	products,
	purchaseOrders,
	salesOrders,
	shiftAssignments,
	socialChannels,
	socialPosts,
	staffMembers,
	stockLevels
} from '../db/schema.js';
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
	activeSocialChannels: number;
	productCount: number;
	lowStockCount: number;
	openPoCount: number;
	staffCount: number;
	todayShiftCount: number;
	draftShiftCount: number;
	contactCount: number;
	openLeadCount: number;
	openDealCount: number;
};

export async function dashboardSummary(
	db: Database,
	today: string,
	days: DashboardPeriod
): Promise<DashboardSummary> {
	const since = sql`(${today}::date - ${days - 1}::int)`;
	const [
		sales,
		daily,
		open,
		accounts,
		pendingApprovals,
		posts,
		activeChannels,
		productStock,
		openPos,
		staffRows,
		todayShifts,
		draftShifts,
		contactRows,
		openLeads,
		openDeals
	] = await Promise.all([
		db
			.select({ orders: count(), total: sum(salesOrders.totalIdr) })
			.from(salesOrders)
			.where(
				and(
					gte(salesOrders.orderedOn, since),
					lte(salesOrders.orderedOn, sql`${today}::date`),
					ne(salesOrders.status, 'dibatalkan')
				)
			),
		db
			.select({
				date: sql<string>`${salesOrders.orderedOn}::text`,
				total: sum(salesOrders.totalIdr)
			})
			.from(salesOrders)
			.where(
				and(
					gte(salesOrders.orderedOn, since),
					lte(salesOrders.orderedOn, sql`${today}::date`),
					ne(salesOrders.status, 'dibatalkan')
				)
			)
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
			.groupBy(socialPosts.status),
		db.select({ channels: count() }).from(socialChannels).where(eq(socialChannels.status, 'aktif')),
		db
			.select({
				minStock: products.minStock,
				quantityOnHand: stockLevels.quantityOnHand
			})
			.from(products)
			.leftJoin(
				stockLevels,
				and(
					eq(stockLevels.workspaceId, products.workspaceId),
					eq(stockLevels.productId, products.id)
				)
			)
			.where(isNull(products.archivedAt)),
		db
			.select({ pos: count() })
			.from(purchaseOrders)
			.where(inArray(purchaseOrders.status, ['draf', 'dipesan', 'sebagian_diterima'])),
		db.select({ staff: count() }).from(staffMembers).where(isNull(staffMembers.archivedAt)),
		db
			.select({ shifts: count() })
			.from(shiftAssignments)
			.where(sql`${shiftAssignments.workDate} = ${today}::date`),
		db
			.select({ shifts: count() })
			.from(shiftAssignments)
			.where(eq(shiftAssignments.status, 'draf')),
		db.select({ contacts: count() }).from(contacts).where(isNull(contacts.archivedAt)),
		db
			.select({ leads: count() })
			.from(leads)
			.where(
				and(
					inArray(leads.status, ['baru', 'dihubungi', 'tertarik']),
					isNull(leads.convertedContactId)
				)
			),
		db
			.select({ deals: count() })
			.from(deals)
			.where(notInArray(deals.stage, ['menang', 'kalah']))
	]);

	const postsOf = (status: string) => posts.find((row) => row.status === status)?.posts ?? 0;
	const totals = new Map(daily.map((row) => [row.date, Number(row.total ?? 0)]));
	const salesByDay = Array.from({ length: days }, (_, index) => {
		const date = shiftIsoDate(today, index - (days - 1));
		return { date, totalIdr: totals.get(date) ?? 0 };
	});
	const lowStockCount = productStock.filter((row) => {
		const min = Number(row.minStock ?? 0);
		const onHand = Number(row.quantityOnHand ?? 0);
		return min > 0 && onHand <= min;
	}).length;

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
		draftPostCount: postsOf('draf'),
		activeSocialChannels: activeChannels[0]?.channels ?? 0,
		productCount: productStock.length,
		lowStockCount,
		openPoCount: openPos[0]?.pos ?? 0,
		staffCount: staffRows[0]?.staff ?? 0,
		todayShiftCount: todayShifts[0]?.shifts ?? 0,
		draftShiftCount: draftShifts[0]?.shifts ?? 0,
		contactCount: contactRows[0]?.contacts ?? 0,
		openLeadCount: openLeads[0]?.leads ?? 0,
		openDealCount: openDeals[0]?.deals ?? 0
	};
}

function shiftIsoDate(iso: string, offsetDays: number) {
	const date = new Date(`${iso}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() + offsetDays);
	return date.toISOString().slice(0, 10);
}
