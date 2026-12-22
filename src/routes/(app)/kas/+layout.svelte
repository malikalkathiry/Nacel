<script lang="ts">
	import type { Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import SubNavTabs from '#lib/components/shell/SubNavTabs.svelte';

	let { children }: { children: Snippet } = $props();

	const tabs = [
		{ href: resolve('/(app)/kas'), path: '/kas', label: 'Kas & bank' },
		{ href: resolve('/(app)/kas/kategori'), path: '/kas/kategori', label: 'Kategori' },
		{ href: resolve('/(app)/kas/impor'), path: '/kas/impor', label: 'Impor mutasi' },
		{ href: resolve('/(app)/kas/rekonsiliasi'), path: '/kas/rekonsiliasi', label: 'Rekonsiliasi' }
	];
	const isCurrent = (path: string) =>
		path === '/kas' ? page.url.pathname === '/kas' : page.url.pathname.startsWith(path);
</script>

<SubNavTabs
	label="Bagian kas"
	tabs={tabs.map((tab) => ({ href: tab.href, label: tab.label, active: isCurrent(tab.path) }))}
/>
{@render children()}
