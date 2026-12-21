<script lang="ts">
	import { MediaQuery } from 'svelte/reactivity';
	import { resolve } from '$app/paths';
	import PanelRightClose from '@lucide/svelte/icons/panel-right-close';
	import AgentChat from '#lib/components/agent/AgentChat.svelte';
	import type { ChatData } from '#lib/components/agent/chat.js';
	import * as Sheet from '#lib/components/ui/sheet/index.js';

	let { open = $bindable(false) }: { open?: boolean } = $props();

	let chat = $state<ChatData | null>(null);
	let loadFailed = $state(false);
	let content = $state<HTMLElement | null>(null);
	let threadId = $state<string | null>(null);
	const desktop = new MediaQuery('min-width: 768px');

	async function refresh() {
		try {
			const response = await fetch(
				`${resolve('/(app)/agen/panel')}${threadId ? `?thread=${threadId}` : ''}`
			);
			if (!response.ok) throw new Error('gagal');
			chat = (await response.json()) as ChatData;
			loadFailed = false;
		} catch {
			loadFailed = true;
		}
	}

	$effect(() => {
		if (open) void refresh();
	});

	function toggleWithShortcut(event: KeyboardEvent) {
		if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'j') return;
		event.preventDefault();
		open = !open;
	}
</script>

<svelte:window onkeydown={toggleWithShortcut} />

{#snippet body(portalTo: HTMLElement | null)}
	{#if chat}
		<AgentChat
			data={chat}
			{refresh}
			{portalTo}
			onSelectThread={(id: string | null) => {
				threadId = id;
				void refresh();
			}}
		/>
	{:else if loadFailed}
		<p class="rounded-lg border bg-muted px-4 py-3 text-sm" role="alert">
			Chat agen tidak bisa dimuat. Tutup lalu buka lagi.
		</p>
	{:else}
		<p class="px-1 text-sm text-muted-foreground" role="status">Memuat percakapan…</p>
	{/if}
{/snippet}

{#if desktop.current}
	{#if open}
		<aside
			class="flex min-h-0 w-[28rem] shrink-0 flex-col gap-3 overflow-hidden rounded-2xl border bg-card p-4 xl:w-[32rem]"
			aria-label="Agen"
		>
			<div class="flex items-center justify-between">
				<h2 class="text-sm font-semibold">Agen</h2>
				<button
					type="button"
					onclick={() => (open = false)}
					class="flex size-9 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
				>
					<PanelRightClose class="size-4" />
					<span class="sr-only">Sembunyikan agen</span>
				</button>
			</div>
			{@render body(null)}
		</aside>
	{/if}
{:else}
	<Sheet.Root bind:open>
		<Sheet.Content bind:ref={content} side="right" class="w-full gap-0 p-4 sm:max-w-md">
			<Sheet.Header class="px-0 pt-0">
				<Sheet.Title>Agen</Sheet.Title>
				<Sheet.Description>
					Perubahan berdampak menunggu persetujuanmu. Agen tidak pernah memindahkan uang.
				</Sheet.Description>
			</Sheet.Header>
			{@render body(content)}
		</Sheet.Content>
	</Sheet.Root>
{/if}
