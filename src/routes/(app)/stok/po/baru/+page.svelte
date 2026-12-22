<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import ActionForm from '#lib/components/forms/ActionForm.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { formatRupiah } from '#lib/format.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	type Row = { key: number; productId: string; qty: string; price: string };
	let nextKey = 1;
	let supplierId = $state('');
	let rows = $state<Row[]>([{ key: 0, productId: '', qty: '', price: '' }]);
	const ready = $derived(data.suppliers.length > 0 && data.products.length > 0);

	const subtotal = (row: Row) =>
		Math.round(Number(row.qty.replace(',', '.') || 0) * Number(row.price.replace(/\D/g, '') || 0));
	const total = $derived(rows.reduce((sum, row) => sum + subtotal(row), 0));
	const unitOf = (productId: string) => data.products.find((p) => p.id === productId)?.unit ?? '';
	const prefill = (row: Row) => {
		const price = data.prices.find(
			(p) => p.supplierId === supplierId && p.productId === row.productId
		);
		if (price && !row.price) row.price = String(price.unitPriceIdr);
	};
	const prefillAll = () => rows.forEach(prefill);
	const back = () => goto(resolve('/(app)/stok/po'));
	const saved = () => goto(resolve('/(app)/stok/po'), { state: { dibuat: true } });
</script>

<svelte:head><title>Buat PO · Nacel</title></svelte:head>

<div class="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 md:p-8">
	<header class="flex flex-col gap-1">
		<h1 class="text-2xl font-semibold tracking-tight">Buat PO</h1>
		<p class="text-sm text-muted-foreground">
			PO baru berstatus Draf. Stok belum berubah dan tidak ada pesan yang terkirim ke pemasok.
		</p>
	</header>

	{#if !ready}
		<p class="rounded-lg border bg-muted px-4 py-3 text-sm" role="status">
			Tambahkan setidaknya satu pemasok dan satu produk lebih dulu:
			<a class="underline underline-offset-4" href={resolve('/(app)/stok/pemasok')}>Pemasok</a>,
			<a class="underline underline-offset-4" href={resolve('/(app)/stok')}>Produk</a>.
		</p>
	{:else}
		<ActionForm
			action="?/create"
			submitLabel="Simpan draf PO"
			oncancel={back}
			onsuccess={saved}
			class="flex flex-col gap-4 [&_[data-slot=select]]:h-11 [&_input]:h-11"
		>
			{#snippet fields()}
				<Field label="Pemasok" id="po-pemasok">
					<Select
						id="po-pemasok"
						name="supplierId"
						required
						bind:value={supplierId}
						onchange={() => queueMicrotask(prefillAll)}
					>
						<option value="">Pilih pemasok</option>
						{#each data.suppliers as supplier (supplier.id)}
							<option value={supplier.id}>{supplier.name}</option>
						{/each}
					</Select>
				</Field>
				<fieldset class="flex flex-col gap-3">
					<legend class="mb-1 text-sm font-medium">Barang yang dipesan</legend>
					{#each rows as row, index (row.key)}
						<div
							class="grid grid-cols-[1fr_auto] gap-2 rounded-lg border p-3 md:grid-cols-[2fr_1fr_1fr_auto]"
						>
							<Field label="Produk" id={`po-produk-${row.key}`}>
								<Select
									id={`po-produk-${row.key}`}
									name="productId"
									bind:value={row.productId}
									onchange={() => queueMicrotask(() => prefill(row))}
									required
								>
									<option value="">Pilih produk</option>
									{#each data.products as product (product.id)}
										<option value={product.id}>{product.name}</option>
									{/each}
								</Select>
							</Field>
							<Field label={`Jumlah ${unitOf(row.productId)}`.trim()} id={`po-qty-${row.key}`}>
								<Input
									id={`po-qty-${row.key}`}
									name="qty"
									inputmode="decimal"
									required
									bind:value={row.qty}
								/>
							</Field>
							<Field label="Harga satuan (Rp)" id={`po-harga-${row.key}`}>
								<Input
									id={`po-harga-${row.key}`}
									name="unitPriceIdr"
									inputmode="numeric"
									required
									bind:value={row.price}
								/>
							</Field>
							<div class="flex items-end justify-between gap-2 md:flex-col md:justify-end">
								<span class="text-sm tabular-nums">{formatRupiah(subtotal(row))}</span>
								<Button
									type="button"
									variant="ghost"
									class="size-11"
									aria-label={`Hapus baris ${index + 1}`}
									disabled={rows.length === 1}
									onclick={() => (rows = rows.filter((item) => item.key !== row.key))}
								>
									<Trash2 class="size-4" />
								</Button>
							</div>
						</div>
					{/each}
					<Button
						type="button"
						variant="outline"
						class="h-11 self-start"
						onclick={() => rows.push({ key: nextKey++, productId: '', qty: '', price: '' })}
					>
						<Plus class="size-4" />
						Tambah baris
					</Button>
				</fieldset>
				<Field label="Perkiraan tiba (opsional)" id="po-tiba">
					<Input id="po-tiba" name="expectedOn" type="date" />
				</Field>
				<Field label="Catatan (opsional)" id="po-catatan">
					<Textarea id="po-catatan" name="note" maxlength={500} rows={2} />
				</Field>
				<p class="text-right text-sm font-medium">Total: {formatRupiah(total)}</p>
			{/snippet}
		</ActionForm>
	{/if}
</div>
