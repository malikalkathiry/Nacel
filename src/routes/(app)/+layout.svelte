<script lang="ts">
	import { onNavigate } from '$app/navigation';
	import AppShell from '#lib/components/shell/AppShell.svelte';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	onNavigate((navigation) => {
		if (typeof document === 'undefined' || !('startViewTransition' in document)) return;
		if (navigation.from?.url.pathname === navigation.to?.url.pathname) return;
		return new Promise<void>((resolve) => {
			document.startViewTransition(async () => {
				resolve();
				await navigation.complete;
			});
		});
	});
</script>

<AppShell account={data.account} pendingApprovals={data.pendingApprovals}>
	{@render children()}
</AppShell>
