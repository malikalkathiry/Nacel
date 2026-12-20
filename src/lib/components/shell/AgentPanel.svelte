<script lang="ts">
	import { resolve } from '$app/paths';
	import AgentChat from '#lib/components/agent/AgentChat.svelte';
	import type { ChatData } from '#lib/components/agent/chat.js';
	import * as Sheet from '#lib/components/ui/sheet/index.js';

	let { open = $bindable(false) }: { open?: boolean } = $props();

	let chat = $state<ChatData | null>(null);
	let loadFailed = $state(false);
	let content = $state<HTMLElement | null>(null);

	async function refresh() {
		try {
			const response = await fetch(resolve('/(app)/agen/panel'));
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

<Sheet.Root bind:open>
	<Sheet.Content bind:ref={content} side="right" class="w-full gap-0 p-4 sm:max-w-md">
		<Sheet.Header class="px-0 pt-0">
			<Sheet.Title>Agen</Sheet.Title>
			<Sheet.Description>
				Perubahan berdampak menunggu persetujuanmu. Agen tidak pernah memindahkan uang.
			</Sheet.Description>
		</Sheet.Header>
		{#if chat}
			<AgentChat data={chat} {refresh} portalTo={content} />
		{:else if loadFailed}
			<p class="rounded-lg border bg-muted px-4 py-3 text-sm" role="alert">
				Chat agen tidak bisa dimuat. Tutup lalu buka lagi.
			</p>
		{:else}
			<p class="px-1 text-sm text-muted-foreground" role="status">Memuat percakapan…</p>
		{/if}
	</Sheet.Content>
</Sheet.Root>
