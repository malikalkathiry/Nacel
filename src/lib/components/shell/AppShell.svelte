<script lang="ts">
	import type { Snippet } from 'svelte';
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Moon from '@lucide/svelte/icons/moon';
	import PanelLeftOpen from '@lucide/svelte/icons/panel-left-open';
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

	const sidebarStorageKey = 'nacel:sidebar-open';

	let {
		account,
		pendingApprovals,
		children
	}: { account: Account; pendingApprovals: number; children: Snippet } = $props();
	let menuOpen = $state(false);
	let agentOpen = $state(false);
	let sidebarOpen = $state(true);
	const onAgentPage = $derived(page.url.pathname === resolve('/(app)/agen'));
	const onStudioEditor = $derived(page.route.id === '/(app)/studio/[id]');
	let editorSidebarOpen = $state(false);
	const showSidebar = $derived(onStudioEditor ? editorSidebarOpen : sidebarOpen);

	onMount(() => {
		sidebarOpen = localStorage.getItem(sidebarStorageKey) !== '0';
	});

	function setSidebar(open: boolean) {
		if (onStudioEditor) {
			editorSidebarOpen = open;
			return;
		}
		sidebarOpen = open;
		localStorage.setItem(sidebarStorageKey, open ? '1' : '0');
	}
</script>

<div class="flex min-h-dvh flex-col bg-background md:h-dvh md:flex-row md:gap-2 md:p-2">
	{#if showSidebar}
		<aside
			class="hidden w-64 shrink-0 overflow-hidden rounded-2xl border bg-sidebar md:block"
			aria-label="Navigasi"
		>
			<SidebarNav {account} {pendingApprovals} onCollapse={() => setSidebar(false)} />
		</aside>
	{/if}

	<div
		class="flex min-w-0 flex-1 flex-col bg-card md:min-h-0 md:overflow-hidden md:rounded-2xl md:border"
	>
		<header
			class="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-2 border-b bg-card px-4 pt-[env(safe-area-inset-top)] md:static"
		>
			{#if !showSidebar}
				<Button
					variant="ghost"
					size="icon"
					class="hidden size-11 md:inline-flex"
					onclick={() => setSidebar(true)}
				>
					<PanelLeftOpen class="size-5" />
					<span class="sr-only">Tampilkan menu</span>
				</Button>
			{/if}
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
					variant="ghost"
					size="icon"
					class="hidden size-11 md:inline-flex"
					aria-expanded={agentOpen}
					onclick={() => (agentOpen = !agentOpen)}
				>
					<Sparkles class="size-5" />
					<span class="sr-only">{agentOpen ? 'Sembunyikan agen' : 'Tampilkan agen'}</span>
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

		<main
			class="flex-1 pb-24 md:min-h-0 md:overflow-y-auto md:pb-0"
			style="view-transition-name: main-content;"
		>
			{@render children()}
		</main>
	</div>

	{#if !onAgentPage}
		<AgentPanel bind:open={agentOpen} />
	{/if}
</div>

<BottomTabs {pendingApprovals} onOpenMenu={() => (menuOpen = true)} />

<Sheet.Root bind:open={menuOpen}>
	<Sheet.Content side="left" class="w-72 gap-0 bg-sidebar p-0 md:hidden">
		<Sheet.Header class="sr-only">
			<Sheet.Title>Menu</Sheet.Title>
			<Sheet.Description>Daftar modul Nacel</Sheet.Description>
		</Sheet.Header>
		<SidebarNav {account} {pendingApprovals} onNavigate={() => (menuOpen = false)} />
	</Sheet.Content>
</Sheet.Root>
