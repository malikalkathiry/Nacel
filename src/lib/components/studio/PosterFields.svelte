<script lang="ts">
	import { resolve } from '$app/paths';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import { formatRupiah } from '#lib/format.js';
	import { uploadLimits, type PosterTemplate } from '#lib/studio/templates.js';

	let {
		template,
		products,
		values = {}
	}: {
		template: PosterTemplate;
		products: { id: string; name: string; sellPriceIdr: number | null }[];
		values?: Record<string, unknown>;
	} = $props();

	const textOf = (key: string, fallback = '') =>
		typeof values[key] === 'string' ? values[key] : fallback;
	const idOf = (key: string, field: 'productId' | 'fileId') => {
		const value = values[key] as Record<string, string> | undefined;
		return value?.[field] ?? '';
	};
</script>

{#each template.slots as slot (slot.key)}
	{#if slot.kind === 'text'}
		<Field label={slot.required ? slot.label : `${slot.label} (opsional)`} id={`slot-${slot.key}`}>
			<Input
				id={`slot-${slot.key}`}
				name={slot.key}
				value={textOf(slot.key)}
				required={slot.required}
				maxlength={slot.maxLength}
			/>
		</Field>
	{:else if slot.kind === 'price'}
		<Field
			label={slot.label}
			id={`slot-${slot.key}`}
			hint="Harga di poster selalu mengikuti harga jual produk. Atur di menu Stok."
		>
			<Select id={`slot-${slot.key}`} name={slot.key} required value={idOf(slot.key, 'productId')}>
				<option value="">Pilih produk</option>
				{#each products as product (product.id)}
					<option value={product.id}>
						{product.name}{product.sellPriceIdr === null
							? ''
							: ` · ${formatRupiah(product.sellPriceIdr)}`}
					</option>
				{/each}
			</Select>
		</Field>
	{:else if slot.kind === 'image'}
		<Field
			label="Foto (opsional)"
			id="slot-foto"
			hint={`PNG, JPEG, atau WebP, maksimal 2 MB (batas ${uploadLimits.maxFilesPerWorkspace} foto). Foto katalog tidak masuk otomatis.`}
		>
			<input type="hidden" name="fotoLama" value={idOf(slot.key, 'fileId')} />
			{#if idOf(slot.key, 'fileId')}
				<img
					src={resolve('/(app)/studio/berkas/[id]', { id: idOf(slot.key, 'fileId') })}
					alt="Foto terpasang"
					class="h-24 w-24 rounded-md border object-cover"
				/>
			{/if}
			<Input id="slot-foto" name="foto" type="file" accept="image/png,image/jpeg,image/webp" />
			{#if idOf(slot.key, 'fileId')}
				<label class="flex h-11 items-center gap-2 text-sm">
					<input type="checkbox" name="hapusFoto" class="size-4" />
					Hapus foto ini dari poster
				</label>
			{/if}
		</Field>
	{:else}
		<Field label={`${slot.label} (opsional)`} id={`slot-${slot.key}`}>
			<Input
				id={`slot-${slot.key}`}
				name={slot.key}
				type="color"
				value={textOf(slot.key, slot.fallback)}
			/>
		</Field>
	{/if}
{/each}
