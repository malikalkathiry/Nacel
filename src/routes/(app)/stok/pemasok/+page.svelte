<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import Truck from '@lucide/svelte/icons/truck';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import StokCsvImportDialog from '#lib/components/stok/StokCsvImportDialog.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { formatRupiah } from '#lib/format.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const existingSupplierNames = $derived(data.suppliers.map((s) => s.name));
</script>

<ModulePage
	title="Pemasok"
	description="Tempat kamu membeli barang. Pemasok dipakai saat membuat pesanan pembelian."
	emptyTitle="Belum ada pemasok"
	emptyDescription="Tambahkan pemasok pertamamu, atau minta agen mencatatnya."
	agentRequest={{ label: 'Minta agen mencatat pemasok', prompt: 'Catat pemasok baru: ' }}
	icon={Truck}
	hasData={data.suppliers.length > 0}
>
	{#snippet actions()}
		<StokCsvImportDialog
			mode="suppliers"
			action="?/importSuppliers"
			existingKeys={existingSupplierNames}
		/>
		{@render addSupplier()}
	{/snippet}
	{#snippet emptyAction()}
		<div class="flex flex-wrap gap-2">
			<StokCsvImportDialog
				mode="suppliers"
				action="?/importSuppliers"
				existingKeys={existingSupplierNames}
			/>
			{@render addSupplier()}
		</div>
	{/snippet}

	<SavedNotice done={form?.done} />
	<ul class="flex flex-col divide-y rounded-xl border bg-card">
		{#each data.suppliers as supplier (supplier.id)}
			<li class="flex flex-col gap-1 px-4 py-3">
				<span class="font-medium">{supplier.name}</span>
				<span class="text-xs text-muted-foreground">
					{[
						supplier.phoneE164,
						supplier.email,
						supplier.leadTimeDays !== null ? `Pengiriman ${supplier.leadTimeDays} hari` : null
					]
						.filter(Boolean)
						.join(' · ') || 'Belum ada kontak'}
				</span>
				{#each data.prices.filter((price) => price.supplierId === supplier.id) as price (price.productId)}
					<span class="text-xs text-muted-foreground">
						{price.productName}: {formatRupiah(price.unitPriceIdr)} per {price.unit}, minimal {price.minQty}
					</span>
				{/each}
				{#if data.products.length > 0}
					<div class="pt-1">
						{@render setPrice(supplier)}
					</div>
				{/if}
			</li>
		{/each}
	</ul>
</ModulePage>

{#snippet addSupplier()}
	<ActionSheet
		label="Tambah pemasok"
		icon={Plus}
		title="Tambah pemasok"
		description="Pemasok baru tidak membuat pesanan apa pun."
		action="?/createSupplier"
		submitLabel="Simpan pemasok"
	>
		{#snippet fields()}
			<Field label="Nama pemasok" id="nama-pemasok">
				<Input id="nama-pemasok" name="name" required maxlength={120} />
			</Field>
			<Field label="Nomor telepon (opsional)" id="telp-pemasok">
				<Input id="telp-pemasok" name="phone" inputmode="tel" placeholder="0812 3456 7890" />
			</Field>
			<Field label="Email (opsional)" id="email-pemasok">
				<Input id="email-pemasok" name="email" type="email" maxlength={254} />
			</Field>
			<Field label="Lama pengiriman, hari (opsional)" id="lead-pemasok">
				<Input id="lead-pemasok" name="leadTimeDays" inputmode="numeric" pattern="\d{'{1,3}'}" />
			</Field>
			<Field label="Alamat (opsional)" id="alamat-pemasok">
				<Textarea id="alamat-pemasok" name="address" maxlength={500} rows={2} />
			</Field>
			<Field label="Catatan (opsional)" id="catatan-pemasok">
				<Textarea id="catatan-pemasok" name="notes" maxlength={1000} rows={2} />
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet setPrice(supplier: PageProps['data']['suppliers'][number])}
	<ActionSheet
		label="Atur harga"
		variant="outline"
		size="sm"
		title={`Harga dari ${supplier.name}`}
		description="Harga acuan terisi otomatis saat membuat PO. PO yang sudah ada tidak berubah."
		action="?/setPrice"
		submitLabel="Simpan harga"
	>
		{#snippet fields()}
			<input type="hidden" name="supplierId" value={supplier.id} />
			<Field label="Produk" id={`harga-produk-${supplier.id}`}>
				<Select id={`harga-produk-${supplier.id}`} name="productId" required>
					<option value="">Pilih produk</option>
					{#each data.products as product (product.id)}
						<option value={product.id}>{product.name}</option>
					{/each}
				</Select>
			</Field>
			<Field label="Harga satuan (Rp)" id={`harga-nilai-${supplier.id}`}>
				<Input id={`harga-nilai-${supplier.id}`} name="unitPriceIdr" inputmode="numeric" required />
			</Field>
			<Field label="Jumlah minimum (opsional)" id={`harga-min-${supplier.id}`}>
				<Input id={`harga-min-${supplier.id}`} name="minQty" inputmode="decimal" placeholder="1" />
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}
