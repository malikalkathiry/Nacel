import type { Component } from 'svelte';
import { resolve } from '$app/paths';
import type { RouteId } from '$app/types';
import Banknote from '@lucide/svelte/icons/banknote';
import CalendarClock from '@lucide/svelte/icons/calendar-clock';
import CircleHelp from '@lucide/svelte/icons/circle-help';
import ClipboardCheck from '@lucide/svelte/icons/clipboard-check';
import History from '@lucide/svelte/icons/history';
import ImagePlus from '@lucide/svelte/icons/image-plus';
import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
import Megaphone from '@lucide/svelte/icons/megaphone';
import Package from '@lucide/svelte/icons/package';
import Plug from '@lucide/svelte/icons/plug';
import ShoppingCart from '@lucide/svelte/icons/shopping-cart';
import Users from '@lucide/svelte/icons/users';

export type StaticRouteId = Exclude<RouteId, `${string}[${string}`>;
export type NavItem = { href: StaticRouteId; label: string; icon: Component };
export type NavGroup = { label?: string; items: NavItem[] };

export const navigation: NavGroup[] = [
	{
		items: [{ href: '/(app)', label: 'Dashboard', icon: LayoutDashboard }]
	},
	{
		label: 'Operasional',
		items: [
			{ href: '/(app)/penjualan', label: 'Penjualan & pesanan', icon: ShoppingCart },
			{ href: '/(app)/stok', label: 'Stok & pembelian', icon: Package },
			{ href: '/(app)/kas', label: 'Kas & pembukuan', icon: Banknote }
		]
	},
	{
		label: 'Pemasaran',
		items: [
			{ href: '/(app)/medsos', label: 'Medsos & engagement', icon: Megaphone },
			{ href: '/(app)/studio', label: 'Studio poster', icon: ImagePlus }
		]
	},
	{
		label: 'Tim & pelanggan',
		items: [
			{ href: '/(app)/shift', label: 'Staf & shift', icon: CalendarClock },
			{ href: '/(app)/crm', label: 'Pelanggan (CRM)', icon: Users }
		]
	},
	{
		label: 'Lainnya',
		items: [
			{ href: '/(app)/persetujuan', label: 'Persetujuan', icon: ClipboardCheck },
			{ href: '/(app)/koneksi', label: 'Koneksi', icon: Plug },
			{ href: '/(app)/audit', label: 'Audit', icon: History },
			{ href: '/(app)/faq', label: 'FAQ', icon: CircleHelp }
		]
	}
];

export function isActive(pathname: string, href: string) {
	return href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
}

export function hasActiveItem(group: NavGroup, pathname: string) {
	return group.items.some((item) => isActive(pathname, resolveStatic(item.href)));
}

// TypeScript cannot match a union of more than 25 routes against the overloads of resolve
export const resolveStatic = (route: StaticRouteId) => resolve(route as '/(app)');
