<script lang="ts">
	import type { Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import SubNavTabs from '#lib/components/shell/SubNavTabs.svelte';

	let { children }: { children: Snippet } = $props();

	const tabs = [
		{ href: resolve('/(app)/penjualan'), path: '/penjualan', label: 'Pesanan' },
		{ href: resolve('/(app)/penjualan/impor'), path: '/penjualan/impor', label: 'Impor laporan' },
		{
			href: resolve('/(app)/penjualan/identitas'),
			path: '/penjualan/identitas',
			label: 'Identitas kanal'
		}
	];
	const isCurrent = (path: string) =>
		path === '/penjualan'
			? page.url.pathname === '/penjualan' ||
				page.url.pathname.startsWith('/penjualan/baru') ||
				(page.url.pathname.startsWith('/penjualan/') &&
					!page.url.pathname.startsWith('/penjualan/impor') &&
					!page.url.pathname.startsWith('/penjualan/identitas'))
			: page.url.pathname.startsWith(path);
</script>

<SubNavTabs
	label="Bagian penjualan"
	tabs={tabs.map((tab) => ({ href: tab.href, label: tab.label, active: isCurrent(tab.path) }))}
/>
{@render children()}
