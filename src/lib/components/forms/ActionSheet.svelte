<script lang="ts">
	import type { Component, Snippet } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import ActionForm from './ActionForm.svelte';

	let {
		label,
		icon: Icon,
		variant = 'default',
		size = 'default',
		title,
		description,
		action,
		submitLabel,
		fields,
		startOpen = false
	}: {
		label: string;
		icon?: Component<{ class?: string }>;
		variant?: 'default' | 'outline' | 'ghost';
		size?: 'default' | 'sm';
		title: string;
		description: string;
		action: string;
		submitLabel: string;
		fields: Snippet;
		startOpen?: boolean;
	} = $props();

	let open = $state(false);

	$effect(() => {
		if (startOpen) open = true;
	});
</script>

<Button
	{variant}
	{size}
	class="h-11"
	onclick={() => {
		open = true;
	}}
>
	{#if Icon}<Icon class="size-4" />{/if}
	{label}
</Button>

<Dialog.Root bind:open>
	<Dialog.Content>
		<Dialog.Header class="px-5 pt-5 pr-14">
			<Dialog.Title>{title}</Dialog.Title>
			<Dialog.Description>{description}</Dialog.Description>
		</Dialog.Header>
		<ActionForm
			{action}
			{submitLabel}
			{fields}
			oncancel={() => (open = false)}
			onsuccess={() => {
				open = false;
			}}
			footerClass="mt-auto flex flex-col-reverse gap-2 pb-5 sm:flex-row sm:justify-end"
			class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 [&_[data-slot=select]]:h-11 [&_input]:h-11"
		></ActionForm>
	</Dialog.Content>
</Dialog.Root>
