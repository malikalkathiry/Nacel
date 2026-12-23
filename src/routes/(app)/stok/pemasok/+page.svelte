<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import Truck from '@lucide/svelte/icons/truck';
	import ChannelButtons from '#lib/components/contacts/ChannelButtons.svelte';
	import ChannelFields from '#lib/components/contacts/ChannelFields.svelte';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import StokCsvImportDialog from '#lib/components/stok/StokCsvImportDialog.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { formatRupiah } from '#lib/format.js';
	import HoverGlide from '#lib/components/HoverGlide.svelte';
	import { HoverHighlight } from '#lib/hover-highlight.svelte.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const rowGlide = new HoverHighlight();
	const existingSupplierNames = $derived(data.suppliers.map((s) => s.name));
	const formatQty = (value: string) =>
		new Intl.NumberFormat('id-ID', { maximumFractionDigits: 3 }).format(Number(value));
</script>

<ModulePage
	done={form?.done}
	title="Pemasok"
	description="Tempat kamu membeli barang. Pemasok dipakai saat membuat pesanan pembelian."
	emptyTitle="Belum ada pemasok"
	emptyDescription="Tambahkan pemasok pertamamu, atau minta agen mencatatnya."
	agentRequest={{ label: 'Minta agen mencatat pemasok', prompt: 'Catat pemasok baru: ' }}
	icon={Truck}
	hasData={true}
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

	<div class="relative hidden overflow-x-auto rounded-xl border bg-card md:block">
		<HoverGlide highlight={rowGlide} class="bg-row-hover" />
		<table class="relative w-full text-left text-sm">
			<thead class="border-b bg-muted/40 text-xs text-muted-foreground">
				<tr>
					<th class="px-4 py-3 font-medium">Nama pemasok</th>
					<th class="px-4 py-3 font-medium">Nomor WhatsApp</th>
					<th class="px-4 py-3 font-medium">Email</th>
					<th class="px-4 py-3 font-medium">Lama pengiriman</th>
					<th class="px-4 py-3 font-medium">Harga produk</th>
					<th class="px-4 py-3 text-right font-medium">Aksi</th>
				</tr>
			</thead>
			<tbody class="divide-y" data-glide onmouseleave={rowGlide.hide} onfocusout={rowGlide.hide}>
				{#if data.suppliers.length === 0}
					<tr>
						<td colspan="6" class="px-4 py-10 text-center text-sm text-muted-foreground">
							Belum ada pemasok. Tambahkan pemasok, impor CSV, atau minta agen mencatatnya untuk
							mengisi kolom di atas.
						</td>
					</tr>
				{:else}
					{#each data.suppliers as supplier (supplier.id)}
						{@const supplierPrices = data.prices.filter(
							(price) => price.supplierId === supplier.id
						)}
						<tr onmouseenter={rowGlide.move} onfocusin={rowGlide.move}>
							<td class="px-4 py-3 font-medium">{supplier.name}</td>
							<td class="px-4 py-3 text-muted-foreground">{supplier.phoneE164 ?? '—'}</td>
							<td class="px-4 py-3 text-muted-foreground">{supplier.email ?? '—'}</td>
							<td class="px-4 py-3 text-muted-foreground">
								{supplier.leadTimeDays !== null ? `${supplier.leadTimeDays} hari` : '—'}
							</td>
							<td class="px-4 py-3 text-xs text-muted-foreground">
								{#if supplierPrices.length === 0}
									—
								{:else}
									<div class="flex flex-col gap-0.5">
										{#each supplierPrices as price (price.productId)}
											<span>
												{price.productName}: {formatRupiah(price.unitPriceIdr)}/{price.unit} (min {formatQty(
													price.minQty
												)}
												{price.unit})
											</span>
										{/each}
									</div>
								{/if}
							</td>
							<td class="px-4 py-3 text-right">
								<div class="flex flex-wrap items-center justify-end gap-1">
									<ChannelButtons channels={supplier.channels} name={supplier.name} />
									{#if data.products.length > 0}
										{@render setPrice(supplier)}
									{/if}
								</div>
							</td>
						</tr>
					{/each}
				{/if}
			</tbody>
		</table>
	</div>

	{#if data.suppliers.length === 0}
		<p
			class="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground md:hidden"
		>
			Belum ada pemasok. Tambahkan pemasok pertamamu.
		</p>
	{:else}
		<ul class="flex flex-col divide-y rounded-xl border bg-card md:hidden">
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
							{price.productName}: {formatRupiah(price.unitPriceIdr)} per {price.unit}, minimal {formatQty(
								price.minQty
							)}
							{price.unit}
						</span>
					{/each}
					<div class="flex flex-wrap gap-1 pt-1">
						<ChannelButtons channels={supplier.channels} name={supplier.name} />
						{#if data.products.length > 0}
							{@render setPrice(supplier)}
						{/if}
					</div>
				</li>
			{/each}
		</ul>
	{/if}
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
			<Field label="Nomor WhatsApp (opsional)" id="telp-pemasok" hint="Contoh: 0812 3456 7890">
				<Input id="telp-pemasok" name="phone" type="tel" inputmode="tel" />
			</Field>
			<Field label="Email (opsional)" id="email-pemasok">
				<Input id="email-pemasok" name="email" type="email" maxlength={254} />
			</Field>
			<ChannelFields idPrefix="pemasok-baru" />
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
