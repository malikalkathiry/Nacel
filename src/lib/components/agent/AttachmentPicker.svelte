<script lang="ts">
	// Diadaptasi dari SikandarJODD/ai-elements (MIT, Copyright (c) 2026 Sikandar Bhide), https://github.com/SikandarJODD/ai-elements: prompt-input/action-menu dan prompt-input/attachments. Perbedaan: tanpa konteks prompt-input, bits-ui langsung, input berkas bawaan.
	import { DropdownMenu } from 'bits-ui';
	import ClipboardPasteIcon from '@lucide/svelte/icons/clipboard-paste';
	import ImageIcon from '@lucide/svelte/icons/image';
	import PaperclipIcon from '@lucide/svelte/icons/paperclip';
	import PlusIcon from '@lucide/svelte/icons/plus';
	import XIcon from '@lucide/svelte/icons/x';
	import { Button } from '#lib/components/ui/button/index.js';

	let {
		files = $bindable([]),
		disabled = false,
		imagesOnly = false,
		portalTo = null,
		onReject
	}: {
		files: File[];
		disabled?: boolean;
		imagesOnly?: boolean;
		portalTo?: HTMLElement | null;
		onReject: (message: string) => void;
	} = $props();

	const maxFiles = 3;
	const maxFileBytes = 2_000_000;
	const maxTotalBytes = 4_000_000;
	const accepted = $derived(
		imagesOnly ? /^image\/(jpeg|png|webp)$/i : /^(image\/(jpeg|png|webp)|.*\.(csv|txt))$/i
	);
	const acceptedHint = $derived(
		imagesOnly ? 'foto JPG, PNG, atau WebP' : 'foto JPG, PNG, WebP atau berkas CSV, TXT'
	);

	let input: HTMLInputElement | undefined = $state();
	let menuOpen = $state(false);

	const previews = $derived(
		files.map((file) => (file.type.startsWith('image/') ? URL.createObjectURL(file) : null))
	);
	$effect(() => {
		const urls = previews;
		return () => urls.forEach((url) => url && URL.revokeObjectURL(url));
	});

	export function addFiles(picked: Iterable<File> | null) {
		if (!picked) return;
		const next = [...files];
		for (const file of picked) {
			if (!accepted.test(file.type) && !accepted.test(file.name)) {
				onReject(`${file.name}: hanya ${acceptedHint}.`);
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

	async function pasteFromClipboard() {
		try {
			const items = await navigator.clipboard.read();
			const pasted: File[] = [];
			for (const item of items) {
				const type = item.types.find((candidate) => candidate.startsWith('image/'));
				if (type)
					pasted.push(new File([await item.getType(type)], `clipboard.${type.slice(6)}`, { type }));
			}
			if (pasted.length === 0) onReject('Clipboard tidak berisi gambar.');
			else addFiles(pasted);
		} catch {
			onReject('Clipboard tidak bisa dibaca. Tekan Ctrl+V di kolom pesan.');
		}
	}

	const remove = (index: number) => (files = files.filter((_, position) => position !== index));
</script>

<input
	bind:this={input}
	type="file"
	multiple
	hidden
	accept={imagesOnly
		? 'image/jpeg,image/png,image/webp'
		: 'image/jpeg,image/png,image/webp,.csv,.txt'}
	onchange={(event) => addFiles(event.currentTarget.files)}
/>

<DropdownMenu.Root bind:open={menuOpen}>
	<DropdownMenu.Trigger>
		{#snippet child({ props })}
			<Button
				{...props}
				type="button"
				variant="ghost"
				size="icon"
				class="size-10 shrink-0 rounded-full"
				aria-label="Tambah lampiran"
				{disabled}
			>
				<PlusIcon class="size-5" />
			</Button>
		{/snippet}
	</DropdownMenu.Trigger>
	<DropdownMenu.Portal to={portalTo ?? undefined}>
		<DropdownMenu.Content
			side="top"
			align="start"
			sideOffset={8}
			class="z-50 min-w-48 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
		>
			<DropdownMenu.Item
				class="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm outline-none data-highlighted:bg-accent"
				onSelect={() => input?.click()}
			>
				<ImageIcon class="size-4" />
				{imagesOnly ? 'Foto' : 'Foto atau berkas'}
			</DropdownMenu.Item>
			<DropdownMenu.Item
				class="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm outline-none data-highlighted:bg-accent"
				onSelect={pasteFromClipboard}
			>
				<ClipboardPasteIcon class="size-4" /> Tempel dari clipboard
			</DropdownMenu.Item>
		</DropdownMenu.Content>
	</DropdownMenu.Portal>
</DropdownMenu.Root>

{#if files.length > 0}
	<ul class="order-first flex w-full flex-wrap gap-2" aria-label="Lampiran">
		{#each files as file, index (index)}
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
