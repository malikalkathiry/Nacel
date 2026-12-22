<script lang="ts">
	import type { Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';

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

<nav
	class="flex flex-wrap gap-x-1 border-b px-4 min-[400px]:flex-nowrap min-[400px]:overflow-x-auto md:px-8"
	aria-label="Bagian penjualan"
>
	{#each tabs as tab (tab.path)}
		<a
			href={tab.href}
			aria-current={isCurrent(tab.path) ? 'page' : undefined}
			class="flex h-11 shrink-0 items-center border-b-2 px-2 text-sm font-medium min-[400px]:px-3 {isCurrent(
				tab.path
			)
				? 'border-primary text-foreground'
				: 'border-transparent text-muted-foreground hover:text-foreground'}"
		>
			{tab.label}
		</a>
	{/each}
</nav>
{@render children()}
