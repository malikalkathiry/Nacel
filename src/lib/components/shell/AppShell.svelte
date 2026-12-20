<script lang="ts">
	import type { Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Moon from '@lucide/svelte/icons/moon';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import Sun from '@lucide/svelte/icons/sun';
	import { toggleMode } from 'mode-watcher';
	import Logo from '#lib/components/brand/Logo.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Sheet from '#lib/components/ui/sheet/index.js';
	import AgentPanel from './AgentPanel.svelte';
	import BottomTabs from './BottomTabs.svelte';
	import SidebarNav from './SidebarNav.svelte';

	import type { Account } from './account';

	let {
		account,
		pendingApprovals,
		children
	}: { account: Account; pendingApprovals: number; children: Snippet } = $props();
	let menuOpen = $state(false);
	let agentOpen = $state(false);
	const onAgentPage = $derived(page.url.pathname === resolve('/(app)/agen'));
</script>

<div class="flex min-h-dvh">
	<aside class="sticky top-0 hidden h-dvh w-64 shrink-0 border-r bg-sidebar md:block">
		<SidebarNav {account} />
	</aside>

	<div class="flex min-w-0 flex-1 flex-col">
		<header
			class="sticky top-0 z-20 flex h-14 items-center gap-2 border-b bg-card px-4 pt-[env(safe-area-inset-top)]"
		>
			<span class="flex items-center gap-2 md:hidden">
				<Logo size={28} />
				<span class="sr-only font-semibold min-[480px]:not-sr-only">Nacel</span>
			</span>
			<span class="min-w-0 flex-1 truncate text-sm text-muted-foreground">
				{account.workspaceName}
			</span>
			{#if account.isDemo}
				<span class="rounded-full border px-2.5 py-1 text-xs font-medium">Mode Demo</span>
			{/if}
			{#if !onAgentPage}
				<Button
					variant="outline"
					class="hidden h-11 md:inline-flex"
					aria-expanded={agentOpen}
					onclick={() => (agentOpen = !agentOpen)}
				>
					<Sparkles class="size-4" />
					Tanya agen
				</Button>
			{/if}
			<Button variant="ghost" size="icon" class="size-11" onclick={toggleMode}>
				<Sun class="size-5 dark:hidden" />
				<Moon class="hidden size-5 dark:block" />
				<span class="sr-only">Ganti mode terang atau gelap</span>
			</Button>
			<form method="POST" action="/logout">
				<Button type="submit" variant="ghost" class="h-11">Keluar</Button>
			</form>
		</header>

		<main class="flex-1 pb-24 md:pb-0">
			{@render children()}
		</main>
	</div>
</div>

<BottomTabs {pendingApprovals} onOpenMenu={() => (menuOpen = true)} />
{#if !onAgentPage}
	<AgentPanel bind:open={agentOpen} />
{/if}

<Sheet.Root bind:open={menuOpen}>
	<Sheet.Content side="left" class="w-72 gap-0 bg-sidebar p-0 md:hidden">
		<Sheet.Header class="sr-only">
			<Sheet.Title>Menu</Sheet.Title>
			<Sheet.Description>Daftar modul Nacel</Sheet.Description>
		</Sheet.Header>
		<SidebarNav {account} onNavigate={() => (menuOpen = false)} />
	</Sheet.Content>
</Sheet.Root>
