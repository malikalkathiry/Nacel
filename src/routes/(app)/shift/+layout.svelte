<script lang="ts">
	import type { Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import SubNavTabs from '#lib/components/shell/SubNavTabs.svelte';

	let { children }: { children: Snippet } = $props();

	const tabs = [
		{ href: resolve('/(app)/shift'), label: 'Roster' },
		{ href: resolve('/(app)/shift/staf'), label: 'Staf' },
		{ href: resolve('/(app)/shift/jenis'), label: 'Jenis shift' }
	];
	const isCurrent = (href: string) =>
		href === tabs[0].href ? page.url.pathname === href : page.url.pathname.startsWith(href);
</script>

<SubNavTabs
	label="Bagian staf dan shift"
	tabs={tabs.map((tab) => ({ ...tab, active: isCurrent(tab.href) }))}
/>
{@render children()}
