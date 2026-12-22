<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import PanelLeftClose from '@lucide/svelte/icons/panel-left-close';
	import Logo from '#lib/components/brand/Logo.svelte';
	import { cn } from '#lib/utils.js';
	import { isActive, navigation, resolveStatic } from '#lib/navigation.js';
	import type { Account } from './account';

	let {
		account,
		pendingApprovals = 0,
		onNavigate,
		onCollapse
	}: {
		account: Account;
		pendingApprovals?: number;
		onNavigate?: () => void;
		onCollapse?: () => void;
	} = $props();

	const displayName = $derived(account.name ?? account.email);
	const initials = $derived(displayName.trim().slice(0, 2).toUpperCase());
	const profileHref = resolve('/(app)/profil');

	let navEl: HTMLElement | null = $state(null);
	let hoverPill = $state({ top: 0, height: 40, visible: false });

	function movePill(target: EventTarget | null) {
		if (!navEl || !(target instanceof HTMLElement)) return;
		const navRect = navEl.getBoundingClientRect();
		const itemRect = target.getBoundingClientRect();
		hoverPill = {
			top: itemRect.top - navRect.top + navEl.scrollTop,
			height: itemRect.height,
			visible: true
		};
	}

	function hidePill() {
		hoverPill = { ...hoverPill, visible: false };
	}
</script>

<div class="flex h-full flex-col gap-4 p-3">
	<div class="flex h-12 items-center gap-2 px-2">
		<Logo size={32} />
		<span class="flex-1 text-base font-semibold">Nacel</span>
		{#if onCollapse}
			<button
				type="button"
				onclick={onCollapse}
				class="flex size-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
			>
				<PanelLeftClose class="size-4" />
				<span class="sr-only">Sembunyikan menu</span>
			</button>
		{/if}
	</div>

	<nav
		bind:this={navEl}
		onmouseleave={hidePill}
		class="relative flex flex-1 flex-col gap-4 overflow-y-auto"
		aria-label="Menu utama"
	>
		<div
			aria-hidden="true"
			class="pointer-events-none absolute right-0 left-0 rounded-full bg-sidebar-accent transition-[transform,height,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)]"
			style:height={`${hoverPill.height}px`}
			style:transform={`translateY(${hoverPill.top}px)`}
			style:opacity={hoverPill.visible ? 1 : 0}
		></div>
		{#each navigation as group (group.label)}
			<div class="relative z-10 flex flex-col gap-0.5">
				<p class="px-3 py-1 text-[11px] font-semibold tracking-wider text-primary uppercase">
					{group.label}
				</p>
				{#each group.items as item (item.href)}
					{@const href = resolveStatic(item.href)}
					{@const active = isActive(page.url.pathname, href)}
					<a
						{href}
						onclick={onNavigate}
						onmouseenter={(e) => movePill(e.currentTarget)}
						onfocus={(e) => movePill(e.currentTarget)}
						aria-current={active ? 'page' : undefined}
						class={cn(
							'group flex h-10 items-center gap-3 rounded-full border border-transparent px-3 text-sm transition-[color,border-color,background-color] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:outline-none',
							active && 'border-foreground/30 bg-sidebar-accent/70 font-medium'
						)}
					>
						<item.icon
							class="size-4 shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-0.5"
						/>
						<span
							class="flex-1 truncate transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-0.5"
						>
							{item.label}
						</span>
						{#if item.href === '/(app)/persetujuan' && pendingApprovals > 0}
							<span
								class="flex min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-[11px] leading-5 font-medium text-background"
								aria-label={`${pendingApprovals} menunggu`}
							>
								{pendingApprovals > 99 ? '99+' : pendingApprovals}
							</span>
						{/if}
					</a>
				{/each}
			</div>
		{/each}
	</nav>

	<a
		href={profileHref}
		onclick={onNavigate}
		aria-current={isActive(page.url.pathname, profileHref) ? 'page' : undefined}
		class={cn(
			'flex h-14 items-center gap-3 rounded-md px-2 transition-colors hover:bg-sidebar-accent',
			isActive(page.url.pathname, profileHref) && 'bg-sidebar-accent'
		)}
	>
		<span
			class="flex size-9 shrink-0 items-center justify-center rounded-full bg-sidebar-accent text-xs font-medium"
			aria-hidden="true"
		>
			{initials}
		</span>
		<span class="flex min-w-0 flex-col">
			<span class="truncate text-sm font-medium">{displayName}</span>
			<span class="truncate text-xs text-muted-foreground">Profil dan pengaturan</span>
		</span>
	</a>
</div>
