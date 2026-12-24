<script lang="ts">
	import { onMount } from 'svelte';
	import { quintOut } from 'svelte/easing';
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

	const shellGap = 8;

	function panelSlide(node: HTMLElement, { duration }: { duration: number }) {
		const full = node.offsetWidth;
		const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
		return {
			duration: reduceMotion ? 0 : duration,
			easing: quintOut,
			css: (t: number) =>
				`width: ${t * full}px; margin-left: ${(t - 1) * shellGap}px; opacity: ${t}; transform: translateX(${(1 - t) * 24}px);`
		};
	}

	const widthKey = 'nacel:agent-width';
	const minWidth = 320;
	const defaultWidth = 448;
	const maxWidth = () => Math.max(minWidth, Math.floor(window.innerWidth * 0.6));
	const clampWidth = (value: number) => Math.min(Math.max(value, minWidth), maxWidth());
	let width = $state(defaultWidth);
	let resizing = $state(false);

	onMount(() => {
		const saved = Number(localStorage.getItem(widthKey));
		if (Number.isFinite(saved) && saved > 0) width = clampWidth(saved);
	});

	function startResize(event: PointerEvent) {
		event.preventDefault();
		(event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
		resizing = true;
	}

	function moveResize(event: PointerEvent) {
		if (!resizing) return;
		const right = (event.currentTarget as HTMLElement).parentElement!.getBoundingClientRect().right;
		width = clampWidth(right - event.clientX);
	}

	function endResize() {
		if (!resizing) return;
		resizing = false;
		localStorage.setItem(widthKey, String(width));
	}

	function resizeWithKeys(event: KeyboardEvent) {
		if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
		event.preventDefault();
		width = clampWidth(width + (event.key === 'ArrowLeft' ? 24 : -24));
		localStorage.setItem(widthKey, String(width));
	}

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
		<div
			class="flex min-h-0 shrink-0 justify-end overflow-hidden"
			in:panelSlide={{ duration: 260 }}
			out:panelSlide={{ duration: 160 }}
		>
			<aside
				class="relative flex min-h-0 shrink-0 flex-col gap-3 overflow-hidden rounded-2xl border bg-card p-4"
				style:width="{width}px"
				aria-label="Agen"
			>
				<div
					role="slider"
					aria-orientation="vertical"
					aria-label="Ubah lebar panel agen"
					aria-valuemin={minWidth}
					aria-valuemax={maxWidth()}
					aria-valuenow={width}
					tabindex="0"
					class="absolute inset-y-0 left-0 z-10 w-2 cursor-col-resize touch-none transition-colors hover:bg-primary/30 focus-visible:bg-primary/40 focus-visible:outline-none {resizing
						? 'bg-primary/40'
						: ''}"
					onpointerdown={startResize}
					onpointermove={moveResize}
					onpointerup={endResize}
					onpointercancel={endResize}
					onkeydown={resizeWithKeys}
				></div>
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
		</div>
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
