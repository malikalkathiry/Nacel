<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Logo from '#lib/components/brand/Logo.svelte';
	import { cn } from '#lib/utils.js';
	import { isActive, navigation, resolveStatic } from '#lib/navigation.js';
	import type { Account } from './account';

	let { account, onNavigate }: { account: Account; onNavigate?: () => void } = $props();

	const displayName = $derived(account.name ?? account.email);
	const initials = $derived(displayName.trim().slice(0, 2).toUpperCase());
	const profileHref = resolve('/(app)/profil');
</script>

<div class="flex h-full flex-col gap-4 p-3">
	<div class="flex h-12 items-center gap-2 px-2">
		<Logo size={32} />
		<span class="text-base font-semibold">Nacel</span>
	</div>

	<nav class="flex flex-1 flex-col gap-4 overflow-y-auto" aria-label="Menu utama">
		{#each navigation as group (group.label)}
			<div class="flex flex-col gap-0.5">
				<p class="px-2 py-1 text-xs font-medium text-muted-foreground">{group.label}</p>
				{#each group.items as item (item.href)}
					{@const href = resolveStatic(item.href)}
					{@const active = isActive(page.url.pathname, href)}
					<a
						{href}
						onclick={onNavigate}
						aria-current={active ? 'page' : undefined}
						class={cn(
							'flex h-10 items-center gap-3 rounded-md px-2 text-sm transition-colors hover:bg-sidebar-accent',
							active && 'bg-sidebar-accent font-medium'
						)}
					>
						<item.icon class="size-4 shrink-0" />
						<span class="truncate">{item.label}</span>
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
