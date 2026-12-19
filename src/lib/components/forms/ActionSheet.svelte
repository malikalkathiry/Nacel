<script lang="ts">
	import type { Component, Snippet } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Sheet from '#lib/components/ui/sheet/index.js';

	let {
		label,
		icon: Icon,
		variant = 'default',
		size = 'default',
		title,
		description,
		action,
		submitLabel,
		fields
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
	} = $props();

	let open = $state(false);
	let busy = $state(false);
	let message = $state('');
	let form = $state<HTMLFormElement>();
	let pendingKey: string | null = null;

	const clearInvalid = () => {
		pendingKey = null;
		form
			?.querySelectorAll('[aria-invalid]')
			.forEach((field) => field.removeAttribute('aria-invalid'));
	};

	const markInvalid = (names: string[]) => {
		const labels: string[] = [];
		for (const name of names) {
			const field = form?.querySelector<HTMLElement>(`[name="${name}"]`);
			if (!field) continue;
			field.setAttribute('aria-invalid', 'true');
			const label = form?.querySelector(`label[for="${field.id}"]`)?.textContent?.trim();
			if (label) labels.push(label);
		}
		return labels;
	};

	const submit: SubmitFunction = ({ formData }) => {
		busy = true;
		message = '';
		pendingKey ??= crypto.randomUUID();
		formData.set('idempotencyKey', pendingKey);
		return async ({ result, update }) => {
			busy = false;
			if (result.type === 'error') {
				message =
					'Belum ada kepastian data tersimpan. Muat ulang halaman untuk memeriksa sebelum mengirim lagi.';
				return;
			}
			pendingKey = null;
			if (result.type === 'failure') {
				const data = result.data as { message?: string; fields?: string[] } | undefined;
				const labels = markInvalid(data?.fields ?? []);
				message = labels.length
					? `${data?.message ?? 'Isian tidak valid.'} Periksa: ${labels.join(', ')}.`
					: (data?.message ?? 'Gagal menyimpan.');
				return;
			}
			if (result.type === 'success') open = false;
			await update();
		};
	};
</script>

<Button
	{variant}
	{size}
	class={size === 'sm' ? '' : 'h-11'}
	onclick={() => {
		message = '';
		open = true;
	}}
>
	{#if Icon}<Icon class="size-4" />{/if}
	{label}
</Button>

<Sheet.Root bind:open>
	<Sheet.Content side="right" class="w-full sm:max-w-md">
		<Sheet.Header>
			<Sheet.Title>{title}</Sheet.Title>
			<Sheet.Description>{description}</Sheet.Description>
		</Sheet.Header>
		<form
			method="POST"
			{action}
			use:enhance={submit}
			bind:this={form}
			oninput={clearInvalid}
			class="flex flex-1 flex-col gap-4 overflow-y-auto px-4 [&_input]:h-11 [&_select]:h-11"
		>
			{@render fields()}
			{#if message}
				<p
					class="rounded-lg border border-destructive/40 px-3 py-2 text-sm text-destructive"
					role="alert"
				>
					{message}
				</p>
			{/if}
			<Sheet.Footer class="mt-auto px-0">
				<Button type="button" variant="outline" class="h-11" onclick={() => (open = false)}>
					Batal
				</Button>
				<Button type="submit" class="h-11" disabled={busy}>
					{busy ? 'Menyimpan…' : submitLabel}
				</Button>
			</Sheet.Footer>
		</form>
	</Sheet.Content>
</Sheet.Root>
