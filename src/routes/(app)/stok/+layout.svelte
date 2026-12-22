<script lang="ts">
	import type { Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import SubNavTabs from '#lib/components/shell/SubNavTabs.svelte';

	let { children }: { children: Snippet } = $props();

	const tabs = [
		{ href: resolve('/(app)/stok'), label: 'Stok' },
		{ href: resolve('/(app)/stok/pemasok'), label: 'Pemasok' },
		{ href: resolve('/(app)/stok/po'), label: 'Pesanan pembelian' },
		{ href: resolve('/(app)/stok/diterima'), label: 'Barang diterima' }
	];
	const isCurrent = (href: string) =>
		href === tabs[0].href ? page.url.pathname === href : page.url.pathname.startsWith(href);
</script>

<SubNavTabs
	label="Bagian stok dan pembelian"
	tabs={tabs.map((tab) => ({ ...tab, active: isCurrent(tab.href) }))}
/>
{@render children()}
