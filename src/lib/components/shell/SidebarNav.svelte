<script lang="ts">
	import { untrack } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import ChevronDown from '@lucide/svelte/icons/chevron-down';
	import PanelLeftClose from '@lucide/svelte/icons/panel-left-close';
	import Logo from '#lib/components/brand/Logo.svelte';
	import HoverGlide from '#lib/components/HoverGlide.svelte';
	import { HoverHighlight } from '#lib/hover-highlight.svelte.js';
	import { cn } from '#lib/utils.js';
	import {
		hasActiveItem,
		isActive,
		navigation,
		resolveStatic,
		type NavItem
	} from '#lib/navigation.js';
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

	const navId = $props.id();
	const displayName = $derived(account.name ?? account.email);
	const initials = $derived(displayName.trim().slice(0, 2).toUpperCase());
	const profileHref = resolve('/(app)/profil');

	const itemGlide = new HoverHighlight();
	const activeGroup = $derived(
		navigation.find((group) => group.label && hasActiveItem(group, page.url.pathname))?.label ??
			null
	);
	let openGroups = $state<Record<string, boolean>>(
		Object.fromEntries(
			navigation
				.filter((group): group is { label: string; items: NavItem[] } =>
					Boolean(group.label && hasActiveItem(group, page.url.pathname))
				)
				.map((group) => [group.label, true])
		)
	);
	let lastActiveGroup = untrack(() => activeGroup);

	$effect(() => {
		if (activeGroup !== lastActiveGroup) {
			lastActiveGroup = activeGroup;
			if (activeGroup) openGroups[activeGroup] = true;
		}
	});

	function toggleGroup(label: string) {
		openGroups[label] = !openGroups[label];
	}
</script>

{#snippet countBadge(count: number, label: string)}
	<span
		class="flex min-w-5 items-center justify-center rounded-full bg-destructive px-1.5 text-[11px] leading-5 font-medium text-background"
		aria-label={label}
	>
		{count > 99 ? '99+' : count}
	</span>
{/snippet}

{#snippet crmDot(count: number)}
	<span
		class="size-2 shrink-0 rounded-full bg-primary"
		role="img"
		aria-label={`${count} kontak baru`}
	></span>
{/snippet}

{#snippet navLink(item: NavItem)}
	{@const href = resolveStatic(item.href)}
	{@const active = isActive(page.url.pathname, href)}
	<a
		{href}
		onclick={onNavigate}
		onmouseenter={itemGlide.move}
		onfocus={itemGlide.move}
		aria-current={active ? 'page' : undefined}
		class={cn(
			'group flex h-10 items-center gap-3 rounded-full border border-transparent px-3 text-sm transition-[color,border-color,background-color,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:outline-none active:scale-[0.98] motion-reduce:transition-none',
			active && 'border-foreground/30 bg-sidebar-accent/70 font-medium'
		)}
	>
		<item.icon
			class="size-4 shrink-0 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-0.5 motion-reduce:transition-none"
		/>
		<span
			class="flex-1 truncate transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-0.5 motion-reduce:transition-none"
		>
			{item.label}
		</span>
		{#if item.href === '/(app)/persetujuan' && pendingApprovals > 0}
			{@render countBadge(pendingApprovals, `${pendingApprovals} menunggu`)}
		{:else if item.href === '/(app)/crm'}
			{#if crm.newLeads + crm.replies > 0}
				{@render crmDot(crm.newLeads + crm.replies)}
			{/if}
			{#if crm.tasks > 0}
				{@render countBadge(crm.tasks, `${crm.tasks} tugas terbuka`)}
			{/if}
		{/if}
	</a>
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
		class="relative flex flex-1 flex-col gap-1.5 overflow-y-auto"
		aria-label="Menu utama"
	>
		<HoverGlide highlight={itemGlide} class="rounded-full bg-sidebar-accent" />
		{#each navigation as group, index (group.label ?? group.items[0]?.href ?? index)}
			{#if group.label}
				{@const label = group.label}
				{@const open = !!openGroups[label]}
				{@const groupActive = activeGroup === label}
				{@const panelId = `${navId}-group-${index}`}
				<div class="relative z-10 flex flex-col">
					<button
						type="button"
						onclick={() => toggleGroup(label)}
						onmouseenter={itemGlide.move}
						onfocus={itemGlide.move}
						aria-expanded={open}
						aria-controls={panelId}
						class={cn(
							'group flex h-10 items-center gap-2 rounded-full border border-transparent px-3 text-left transition-[color,border-color,background-color,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] focus-visible:outline-none active:scale-[0.98] motion-reduce:transition-none',
							groupActive && !open && 'border-foreground/20 bg-sidebar-accent/50'
						)}
					>
						<span
							class={cn(
								'flex-1 truncate text-[11px] font-semibold tracking-wider uppercase transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-0.5 motion-reduce:transition-none',
								open || groupActive
									? 'text-primary'
									: 'text-foreground/75 group-hover:text-foreground'
							)}
						>
							{label}
						</span>
						{#if !open}
							{#if label === 'Lainnya' && pendingApprovals > 0}
								{@render countBadge(pendingApprovals, `${pendingApprovals} menunggu`)}
							{:else if label === 'Tim & pelanggan'}
								{#if crm.newLeads + crm.replies > 0}
									{@render crmDot(crm.newLeads + crm.replies)}
								{/if}
								{#if crm.tasks > 0}
									{@render countBadge(crm.tasks, `${crm.tasks} tugas terbuka`)}
								{/if}
							{/if}
						{/if}
						<ChevronDown
							class={cn(
								'size-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
								open && 'rotate-180 text-primary'
							)}
							aria-hidden="true"
						/>
					</button>

					<div
						id={panelId}
						inert={!open}
						class={cn(
							'grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
							open ? 'grid-rows-[1fr] opacity-100' : 'pointer-events-none grid-rows-[0fr] opacity-0'
						)}
					>
						<div class="overflow-hidden">
							<div
								class={cn(
									'flex flex-col gap-0.5 pt-1 pb-2 pl-2 transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none',
									open ? 'translate-y-0' : '-translate-y-1'
								)}
							>
								{#each group.items as item (item.href)}
									{@render navLink(item)}
								{/each}
							</div>
						</div>
					</div>
				</div>
			{:else}
				<div class="relative z-10 flex flex-col gap-0.5">
					{#each group.items as item (item.href)}
						{@render navLink(item)}
					{/each}
				</div>
			{/if}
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
