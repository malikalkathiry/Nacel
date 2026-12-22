<script lang="ts">
	import { page } from '$app/state';
	import ClipboardCheck from '@lucide/svelte/icons/clipboard-check';
	import House from '@lucide/svelte/icons/house';
	import Menu from '@lucide/svelte/icons/menu';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import type { Component } from 'svelte';
	import { cn } from '#lib/utils.js';
	import { isActive, resolveStatic, type StaticRouteId } from '#lib/navigation.js';

	let { pendingApprovals, onOpenMenu }: { pendingApprovals: number; onOpenMenu: () => void } =
		$props();

	const tabs: Array<{ href: StaticRouteId; label: string; icon: Component; badge?: number }> =
		$derived([
			{ href: '/(app)', label: 'Home', icon: House },
			{
				href: '/(app)/persetujuan',
				label: 'Persetujuan',
				icon: ClipboardCheck,
				badge: pendingApprovals
			},
			{ href: '/(app)/agen', label: 'Agen', icon: Sparkles }
		]);
</script>

<nav
	aria-label="Navigasi bawah"
	class="fixed inset-x-0 bottom-0 z-30 flex border-t bg-card pb-[env(safe-area-inset-bottom)] md:hidden"
>
	{#each tabs as tab (tab.href)}
		{@const href = resolveStatic(tab.href)}
		{@const active = isActive(page.url.pathname, href)}
		<a
			{href}
			aria-current={active ? 'page' : undefined}
			class={cn(
				'flex h-16 flex-1 flex-col items-center justify-center gap-0.5 text-xs text-muted-foreground transition-[color,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] hover:text-foreground active:scale-95',
				active && 'font-medium text-primary hover:text-primary'
			)}
		>
			<span class="relative">
				<tab.icon class="size-5" />
				{#if tab.badge}
					<span
						class="absolute -top-2 -right-3.5 flex min-w-4 items-center justify-center rounded-full bg-destructive px-1 text-[10px] leading-4 font-medium text-background"
						aria-hidden="true"
					>
						{tab.badge > 9 ? '9+' : tab.badge}
					</span>
				{/if}
			</span>
			{tab.label}
			{#if tab.badge}
				<span class="sr-only">, {tab.badge} menunggu</span>
			{/if}
		</a>
	{/each}
	<button
		type="button"
		onclick={onOpenMenu}
		class="flex h-16 flex-1 flex-col items-center justify-center gap-0.5 text-xs text-muted-foreground"
	>
		<Menu class="size-5" />
		Menu
	</button>
</nav>
