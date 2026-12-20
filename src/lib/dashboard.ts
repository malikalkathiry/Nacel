export const dashboardPeriods = [7, 30, 90] as const;
export type DashboardPeriod = (typeof dashboardPeriods)[number];
export const defaultDashboardPeriod: DashboardPeriod = 30;

export function parseDashboardPeriod(value: string | null): DashboardPeriod {
	const days = Number(value);
	return dashboardPeriods.find((period) => period === days) ?? defaultDashboardPeriod;
}
