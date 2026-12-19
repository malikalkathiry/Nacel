<script lang="ts">
	import type { Snippet } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { Button } from '#lib/components/ui/button/index.js';

	let {
		action,
		submitLabel,
		fields,
		footerClass = 'flex flex-wrap justify-end gap-2',
		oncancel,
		onsuccess,
		class: className = ''
	}: {
		action: string;
		submitLabel: string;
		fields: Snippet;
		footerClass?: string;
		oncancel: () => void;
		onsuccess: (done?: string) => void | Promise<void>;
		class?: string;
	} = $props();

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
			const fieldsFound = form?.querySelectorAll<HTMLElement>(`[name="${name}"]`) ?? [];
			for (const field of fieldsFound) field.setAttribute('aria-invalid', 'true');
			const label = form?.querySelector(`label[for="${fieldsFound[0]?.id}"]`)?.textContent?.trim();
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
			await update();
			if (result.type === 'success') {
				const data = result.data as { done?: string } | undefined;
				await onsuccess(data?.done);
			}
		};
	};
</script>

<form
	method="POST"
	enctype="multipart/form-data"
	{action}
	use:enhance={submit}
	bind:this={form}
	oninput={clearInvalid}
	class={className}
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
	<div class={footerClass}>
		<Button type="button" variant="outline" class="h-11" onclick={oncancel}>Batal</Button>
		<Button type="submit" class="h-11" disabled={busy}>
			{busy ? 'Menyimpan…' : submitLabel}
		</Button>
	</div>
</form>
