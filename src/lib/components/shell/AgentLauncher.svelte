<script lang="ts">
	import { preloadData } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import { onMount } from 'svelte';
	import AgentChat from '#lib/components/agent/AgentChat.svelte';
	import type { ChatData } from '#lib/components/agent/chat.js';
	import * as Sheet from '#lib/components/ui/sheet/index.js';

	const storageKey = 'nacel-agent-button';
	const size = 56;
	const margin = 8;
	const dragThreshold = 6;

	let open = $state(false);
	let chat = $state<ChatData | null>(null);
	let loadFailed = $state(false);
	let offset = $state({ right: 16, bottom: 88 });
	let drag: { x: number; y: number; right: number; bottom: number; moved: boolean } | null = null;

	const hidden = $derived(page.url.pathname === resolve('/(app)/agen'));

	async function refresh() {
		const result = await preloadData(resolve('/(app)/agen'));
		if (result.type === 'loaded' && result.status === 200) {
			chat = result.data as ChatData;
			loadFailed = false;
		} else {
			loadFailed = true;
		}
	}

	function clamp(value: number, limit: number) {
		return Math.min(Math.max(value, margin), limit - size - margin);
	}

	function readSavedOffset() {
		try {
			const parsed: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
			if (
				parsed &&
				typeof parsed === 'object' &&
				'right' in parsed &&
				'bottom' in parsed &&
				Number.isFinite(parsed.right) &&
				Number.isFinite(parsed.bottom)
			) {
				return { right: Number(parsed.right), bottom: Number(parsed.bottom) };
			}
		} catch {
			localStorage.removeItem(storageKey);
		}
		return null;
	}

	onMount(() => {
		const saved = readSavedOffset();
		if (saved) {
			offset = {
				right: clamp(saved.right, window.innerWidth),
				bottom: clamp(saved.bottom, window.innerHeight)
			};
		} else if (window.innerWidth >= 768) {
			offset = { right: 24, bottom: 24 };
		}
	});

	function press(event: PointerEvent) {
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		drag = {
			x: event.clientX,
			y: event.clientY,
			right: offset.right,
			bottom: offset.bottom,
			moved: false
		};
	}

	function move(event: PointerEvent) {
		if (!drag) return;
		const dx = event.clientX - drag.x;
		const dy = event.clientY - drag.y;
		if (!drag.moved && Math.hypot(dx, dy) < dragThreshold) return;
		drag.moved = true;
		offset = {
			right: clamp(drag.right - dx, window.innerWidth),
			bottom: clamp(drag.bottom - dy, window.innerHeight)
		};
	}

	function release() {
		if (drag?.moved) localStorage.setItem(storageKey, JSON.stringify(offset));
	}

	function toggle() {
		if (drag?.moved) {
			drag = null;
			return;
		}
		drag = null;
		open = true;
		void refresh();
	}
</script>

{#if !hidden}
	<button
		type="button"
		class="fixed z-30 flex size-14 touch-none items-center justify-center rounded-full bg-primary text-primary-foreground shadow-lg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
		style="right: {offset.right}px; bottom: calc({offset.bottom}px + env(safe-area-inset-bottom));"
		onpointerdown={press}
		onpointermove={move}
		onpointerup={release}
		onpointercancel={release}
		onclick={toggle}
	>
		<Sparkles class="size-6" />
		<span class="sr-only">Buka chat agen</span>
	</button>
{/if}

<Sheet.Root bind:open>
	<Sheet.Content side="right" class="w-full gap-0 p-4 sm:max-w-md">
		<Sheet.Header class="px-0 pt-0">
			<Sheet.Title>Agen</Sheet.Title>
			<Sheet.Description>
				Perubahan berdampak menunggu persetujuanmu. Agen tidak pernah memindahkan uang.
			</Sheet.Description>
		</Sheet.Header>
		{#if chat}
			<AgentChat data={chat} {refresh} />
		{:else if loadFailed}
			<p class="rounded-lg border bg-muted px-4 py-3 text-sm" role="alert">
				Chat agen tidak bisa dimuat. Tutup lalu buka lagi.
			</p>
		{:else}
			<p class="px-1 text-sm text-muted-foreground" role="status">Memuat percakapan…</p>
		{/if}
	</Sheet.Content>
</Sheet.Root>
