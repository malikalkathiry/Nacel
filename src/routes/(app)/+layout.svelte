<script lang="ts">
	import { onNavigate } from '$app/navigation';
	import AppShell from '#lib/components/shell/AppShell.svelte';
	import type { LayoutProps } from './$types';

	let { data, children }: LayoutProps = $props();

	onNavigate((navigation) => {
		if (typeof document === 'undefined' || !('startViewTransition' in document)) return;
		const from = navigation.from?.url;
		const to = navigation.to?.url;
		const sameScreen =
			from?.pathname === to?.pathname &&
			!(
				to?.pathname === '/medsos' &&
				(from?.searchParams.get('tampilan') !== to.searchParams.get('tampilan') ||
					from?.searchParams.get('minggu') !== to.searchParams.get('minggu'))
			);
		if (sameScreen) return;
		return new Promise<void>((resolve) => {
			document.startViewTransition(async () => {
				resolve();
				await navigation.complete;
			});
		});
	});
</script>

<AppShell account={data.account} pendingApprovals={data.pendingApprovals} crm={data.crm}>
	{@render children()}
</AppShell>
