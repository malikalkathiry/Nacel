<script lang="ts">
	import type { Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';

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

<nav
	class="flex flex-wrap gap-x-1 border-b px-4 min-[400px]:flex-nowrap min-[400px]:overflow-x-auto md:px-8"
	aria-label="Bagian stok dan pembelian"
>
	{#each tabs as tab (tab.href)}
		<a
			href={tab.href}
			aria-current={isCurrent(tab.href) ? 'page' : undefined}
			class="flex h-11 shrink-0 items-center border-b-2 px-2 text-sm font-medium min-[400px]:px-3 {isCurrent(
				tab.href
			)
				? 'border-primary text-foreground'
				: 'border-transparent text-muted-foreground hover:text-foreground'}"
		>
			{tab.label}
		</a>
	{/each}
</nav>
{@render children()}
