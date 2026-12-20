<script lang="ts">
	// Diadaptasi dari SikandarJODD/ai-elements (MIT, Copyright (c) 2026 Sikandar Bhide), https://github.com/SikandarJODD/ai-elements: prompt-input/attachments. Perbedaan: tanpa konteks prompt-input, tombol + membuka pemilih berkas langsung (menu bits-ui tidak berfungsi di dalam Sheet modal), input berkas bawaan.
	import PaperclipIcon from '@lucide/svelte/icons/paperclip';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import XIcon from '@lucide/svelte/icons/x';
	import { Button } from '#lib/components/ui/button/index.js';

	let {
		files = $bindable([]),
		disabled = false,
		onReject
	}: { files: File[]; disabled?: boolean; onReject: (message: string) => void } = $props();

	const maxFiles = 3;
	const maxFileBytes = 2_000_000;
	const maxTotalBytes = 4_000_000;
	const accepted = /^(image\/(jpeg|png|webp)|.*\.(csv|txt))$/i;

	let input: HTMLInputElement | undefined = $state();

	const previews = $derived(
		files.map((file) => (file.type.startsWith('image/') ? URL.createObjectURL(file) : null))
	);
	$effect(() => {
		const urls = previews;
		return () => urls.forEach((url) => url && URL.revokeObjectURL(url));
	});

	function addFiles(picked: FileList | null) {
		if (!picked) return;
		const next = [...files];
		for (const file of picked) {
			if (!accepted.test(file.type) && !accepted.test(file.name)) {
				onReject(`${file.name}: hanya foto JPG, PNG, WebP atau berkas CSV, TXT.`);
				continue;
			}
			if (file.size > maxFileBytes) {
				onReject(`${file.name} melebihi 2 MB.`);
				continue;
			}
			if (next.length >= maxFiles) {
				onReject(`Maksimal ${maxFiles} lampiran per pesan.`);
				break;
			}
			if (next.reduce((sum, item) => sum + item.size, file.size) > maxTotalBytes) {
				onReject('Total lampiran melebihi 4 MB.');
				break;
			}
			next.push(file);
		}
		files = next;
		if (input) input.value = '';
	}

	const remove = (index: number) => (files = files.filter((_, position) => position !== index));
</script>

<input
	bind:this={input}
	type="file"
	multiple
	hidden
	accept="image/jpeg,image/png,image/webp,.csv,.txt"
	onchange={(event) => addFiles(event.currentTarget.files)}
/>

<Button
	type="button"
	variant="outline"
	size="icon"
	class="size-12 shrink-0 rounded-xl"
	aria-label="Tambah foto atau berkas"
	{disabled}
	onclick={() => input?.click()}
>
	<PlusIcon class="size-5" />
</Button>

{#if files.length > 0}
	<ul class="order-first flex w-full flex-wrap gap-2" aria-label="Lampiran">
		{#each files as file, index (file.name + index)}
			<li
				class="group relative flex items-center gap-2 rounded-md border bg-background {previews[
					index
				]
					? 'size-16'
					: 'h-9 max-w-full px-2'}"
			>
				{#if previews[index]}
					<img src={previews[index]} alt={file.name} class="size-full rounded-md object-cover" />
				{:else}
					<PaperclipIcon class="size-4 shrink-0 text-muted-foreground" />
					<span class="min-w-0 truncate text-sm">{file.name}</span>
				{/if}
				<button
					type="button"
					class="absolute -top-1.5 -right-1.5 flex size-5 items-center justify-center rounded-full border bg-secondary"
					aria-label="Hapus {file.name}"
					onclick={() => remove(index)}
				>
					<XIcon class="size-3" />
				</button>
			</li>
		{/each}
	</ul>
{/if}
