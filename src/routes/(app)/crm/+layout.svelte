<script lang="ts">
	import type { Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import SubNavTabs from '#lib/components/shell/SubNavTabs.svelte';

	let { children }: { children: Snippet } = $props();

	const tabs = $derived([
		{ href: resolve('/(app)/crm'), label: 'Kontak' },
		{ href: resolve('/(app)/crm/organisasi'), label: 'Organisasi' },
		{ href: resolve('/(app)/crm/lead'), label: 'Lead', badge: page.data.crm?.newLeads },
		{ href: resolve('/(app)/crm/deal'), label: 'Deal' },
		{ href: resolve('/(app)/crm/percakapan'), label: 'Percakapan', badge: page.data.crm?.replies },
		{ href: resolve('/(app)/crm/tugas'), label: 'Tugas', badge: page.data.crm?.tasks }
	]);
	const isCurrent = (href: string) =>
		href === tabs[0].href ? page.url.pathname === href : page.url.pathname.startsWith(href);
</script>

<SubNavTabs
	label="Bagian pelanggan"
	tabs={tabs.map((tab) => ({ ...tab, active: isCurrent(tab.href) }))}
/>
{@render children()}
