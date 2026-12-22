<script lang="ts">
	import type { Component, Snippet } from 'svelte';
	import { resolve } from '$app/paths';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import { Button } from '#lib/components/ui/button/index.js';

	let {
		title,
		description,
		emptyTitle,
		emptyDescription,
		icon: Icon,
		agentRequest,
		hasData = false,
		done,
		actions,
		emptyAction,
		children
	}: {
		title: string;
		description: string;
		emptyTitle: string;
		emptyDescription: string;
		icon: Component<{ class?: string }>;
		agentRequest?: { label: string; prompt: string };
		hasData?: boolean;
		done?: string;
		actions?: Snippet;
		emptyAction?: Snippet;
		children?: Snippet;
	} = $props();
</script>

<svelte:head>
	<title>{title} · Nacel</title>
</svelte:head>

<div class="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 md:p-8">
	<header class="flex flex-wrap items-start justify-between gap-3">
		<div class="flex flex-col gap-1">
			<h1 class="text-2xl font-semibold tracking-tight">{title}</h1>
			<p class="text-sm text-muted-foreground">{description}</p>
		</div>
		{#if actions && hasData}
			<div class="flex flex-wrap gap-2">{@render actions()}</div>
		{/if}
	</header>

	<SavedNotice {done} />

	{#if hasData}
		{@render children?.()}
	{:else}
		<section
			class="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card px-6 py-16 text-center"
		>
			<span
				class="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground"
			>
				<Icon class="size-6" />
			</span>
			<h2 class="text-base font-medium">{emptyTitle}</h2>
			<p class="max-w-md text-sm text-muted-foreground">{emptyDescription}</p>
			{#if emptyAction}
				<div class="mt-2">{@render emptyAction()}</div>
			{/if}
			{#if agentRequest}
				<Button
					variant="outline"
					class="mt-2 h-11"
					href={`${resolve('/(app)/agen')}?pesan=${encodeURIComponent(agentRequest.prompt)}`}
				>
					<Sparkles class="size-4" />
					{agentRequest.label}
				</Button>
			{/if}
		</section>
	{/if}
</div>
