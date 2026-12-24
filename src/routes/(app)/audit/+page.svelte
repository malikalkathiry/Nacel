<script lang="ts">
	import { page } from '$app/state';
	import History from '@lucide/svelte/icons/history';
	import ShieldAlert from '@lucide/svelte/icons/shield-alert';
	import ShieldCheck from '@lucide/svelte/icons/shield-check';
	import { resolve } from '$app/paths';
	import { Button } from '#lib/components/ui/button/index.js';
	import { actorLabels, eventLabels, formatDateTime } from '#lib/format.js';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
</script>

<svelte:head>
	<title>Audit · Nacel</title>
</svelte:head>

<div class="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 md:p-8">
	<header class="flex flex-wrap items-start justify-between gap-3">
		<div class="flex flex-col gap-1">
			<h1 class="text-2xl font-semibold tracking-tight">Audit</h1>
			<p class="text-sm text-muted-foreground">
				Catatan semua tindakan agen dan operator. Tidak bisa diubah atau dihapus.
			</p>
		</div>
		{#if data.chain.checked > 0}
			{#if data.chain.valid}
				<span class="inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm">
					<ShieldCheck class="size-4" /> Rantai utuh · {data.chain.checked} peristiwa
				</span>
			{:else}
				<span
					class="inline-flex items-center gap-1.5 rounded-full border border-destructive/40 px-3 py-1 text-sm text-destructive"
					role="alert"
				>
					<ShieldAlert class="size-4" /> Rantai rusak di peristiwa #{data.chain.brokenSeq}
				</span>
			{/if}
		{/if}
	</header>

	{#if data.events.length === 0}
		<section
			class="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card px-6 py-16 text-center"
		>
			<span
				class="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground"
			>
				<History class="size-6" />
			</span>
			<h2 class="text-base font-medium">Belum ada peristiwa</h2>
			<p class="max-w-md text-sm text-muted-foreground">
				Peristiwa akan tercatat di sini sejak tindakan pertama.
			</p>
		</section>
	{:else}
		<ol class="divide-y rounded-xl border bg-card">
			{#each data.events as event (event.seq)}
				<li class="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-3 text-sm">
					<span class="w-12 text-xs text-muted-foreground tabular-nums">#{event.seq}</span>
					<span class="font-medium">{eventLabels[event.eventType] ?? event.eventType}</span>
					<span class="text-muted-foreground">
						{actorLabels[event.actorType] ?? event.actorType}
					</span>
					{#if event.summary}
						<span class="basis-full pl-16 text-muted-foreground sm:basis-auto sm:pl-0">
							{event.summary}
						</span>
					{/if}
					<span class="ml-auto text-xs text-muted-foreground">
						{formatDateTime(event.occurredAt, page.data.timezone)}
					</span>
				</li>
			{/each}
		</ol>
		{#if data.events.length < data.chain.checked}
			<div class="flex flex-wrap items-center justify-between gap-3 text-sm text-muted-foreground">
				<span>{data.events.length} terbaru dari {data.chain.checked} peristiwa</span>
				{#if data.events.length < data.maxShown}
					<Button
						variant="outline"
						href={`${resolve('/(app)/audit')}?tampil=${data.events.length + data.pageSize}`}
						data-sveltekit-reset={false}
					>
						Muat {Math.min(data.pageSize, data.chain.checked - data.events.length)} sebelumnya
					</Button>
				{/if}
			</div>
		{/if}
	{/if}
</div>
