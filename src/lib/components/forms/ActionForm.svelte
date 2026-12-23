<script lang="ts">
	import type { Snippet } from 'svelte';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { page } from '$app/state';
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

	const submitAction = $derived(
		action.startsWith('?/') && page.url.search ? `${page.url.search}&${action.slice(1)}` : action
	);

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

	const formatHint = (field: HTMLElement) => {
		if (field instanceof HTMLInputElement) {
			if (field.type === 'tel') return 'diawali 08 atau +62, misalnya 0812 3456 7890';
			if (field.type === 'email') return 'contohnya nama@toko.com';
			if (field.inputMode === 'numeric' && field.name.endsWith('Idr'))
				return /^0+$/.test(field.value.trim())
					? 'harus lebih dari 0'
					: 'tulis angka saja, misalnya 1.500.000';
			if (field.inputMode === 'numeric') return 'tulis angka bulat saja';
			if (field.inputMode === 'decimal') return 'tulis angka saja, misalnya 2 atau 2,5';
		}
		return field.id
			? form?.querySelector(`#${CSS.escape(field.id)}-hint`)?.textContent?.trim()
			: '';
	};

	const markInvalid = (names: string[]) => {
		const problems: string[] = [];
		for (const name of names) {
			const fieldsFound = form?.querySelectorAll<HTMLElement>(`[name="${name}"]`) ?? [];
			for (const field of fieldsFound) field.setAttribute('aria-invalid', 'true');
			const first = fieldsFound[0];
			const label = form
				?.querySelector(`label[for="${first?.id}"]`)
				?.textContent?.replace(/\s*\(opsional\)\s*$/, '')
				.trim();
			if (!label || !first) continue;
			const hint = formatHint(first)?.replace(/\.$/, '');
			problems.push(hint ? `${label}: ${hint}.` : `${label} belum sesuai.`);
		}
		return problems;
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
				const problems = markInvalid(data?.fields ?? []);
				message = problems.length
					? `Belum tersimpan. ${problems.join(' ')}`
					: (data?.message ?? 'Gagal menyimpan.');
				form?.querySelector<HTMLElement>('[aria-invalid="true"]:not([tabindex="-1"])')?.focus();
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
	action={submitAction}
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
