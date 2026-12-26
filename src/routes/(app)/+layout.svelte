<script lang="ts">
	import AppShell from '#lib/components/shell/AppShell.svelte';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();
</script>

<AppShell account={data.account} pendingApprovals={data.pendingApprovals} crm={data.crm}>
	{@render children()}
</AppShell>
