<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import PanelLeftClose from '@lucide/svelte/icons/panel-left-close';
	import Logo from '#lib/components/brand/Logo.svelte';
	import HoverGlide from '#lib/components/HoverGlide.svelte';
	import { HoverHighlight } from '#lib/hover-highlight.svelte.js';
	import { cn } from '#lib/utils.js';
	import { isActive, navigation, resolveStatic } from '#lib/navigation.js';
	import type { Account, CrmAttention } from './account';

	let {
		account,
		pendingApprovals = 0,
		crm = { tasks: 0, newLeads: 0, replies: 0 },
		onNavigate,
		onCollapse
	}: {
		account: Account;
		pendingApprovals?: number;
		crm?: CrmAttention;
		onNavigate?: () => void;
		onCollapse?: () => void;
	} = $props();

	const displayName = $derived(account.name ?? account.email);
	const initials = $derived(displayName.trim().slice(0, 2).toUpperCase());
	const profileHref = resolve('/(app)/profil');

	const itemGlide = new HoverHighlight();
</script>

{#snippet countBadge(count: number, label: string)}
	<span
		class="flex min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-[11px] leading-5 font-medium text-background"
		aria-label={label}
	>
		{count > 99 ? '99+' : count}
	</span>
{/snippet}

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
		onmouseleave={itemGlide.hide}
		onfocusout={itemGlide.hide}
		class="relative flex flex-1 flex-col gap-4 overflow-y-auto"
		aria-label="Menu utama"
	>
		<HoverGlide highlight={itemGlide} class="rounded-full bg-sidebar-accent" />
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
						onmouseenter={itemGlide.move}
						onfocus={itemGlide.move}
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
							{@render countBadge(pendingApprovals, `${pendingApprovals} menunggu`)}
						{:else if item.href === '/(app)/crm'}
							{#if crm.newLeads + crm.replies > 0}
								<span
									class="size-2 shrink-0 rounded-full bg-primary"
									role="img"
									aria-label={`${crm.newLeads + crm.replies} kontak baru`}
								></span>
							{/if}
							{#if crm.tasks > 0}
								{@render countBadge(crm.tasks, `${crm.tasks} tugas terbuka`)}
							{/if}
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
