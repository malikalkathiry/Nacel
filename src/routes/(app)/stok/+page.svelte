<script lang="ts">
	import Package from '@lucide/svelte/icons/package';
	import Plus from '@lucide/svelte/icons/plus';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const formatQuantity = (value: string) =>
		new Intl.NumberFormat('id-ID', { maximumFractionDigits: 3 }).format(Number(value));
	const isLow = (product: PageProps['data']['products'][number]) =>
		Number(product.minStock) > 0 && Number(product.quantityOnHand) <= Number(product.minStock);
</script>

<ModulePage
	title="Stok & pembelian"
	description="Produk, stok, pemasok, dan pesanan pembelian."
	emptyTitle="Belum ada produk"
	emptyDescription="Tambahkan produk pertamamu, atau minta agen mencatatnya."
	agentRequest={{ label: 'Minta agen mencatat produk', prompt: 'Catat produk baru: ' }}
	icon={Package}
	hasData={data.products.length > 0}
>
	{#snippet actions()}
		{@render addProduct()}
	{/snippet}
	{#snippet emptyAction()}
		{@render addProduct()}
	{/snippet}

	<SavedNotice done={form?.done} />
	<ul class="flex flex-col divide-y rounded-xl border bg-card">
		{#each data.products as product (product.id)}
			<li class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
				<div class="flex min-w-0 flex-col">
					<span class="truncate font-medium">{product.name}</span>
					<span class="text-xs text-muted-foreground">
						{product.sku ? `SKU ${product.sku}` : 'Tanpa SKU'}
					</span>
				</div>
				<div class="flex items-center gap-3">
					<div class="flex flex-col items-end">
						<span class="font-medium tabular-nums">
							{formatQuantity(product.quantityOnHand)}
							{product.unit}
						</span>
						{#if isLow(product)}
							<span class="text-xs text-destructive">Menipis</span>
						{/if}
					</div>
					<ActionSheet
						label="Sesuaikan"
						variant="outline"
						size="sm"
						title={`Sesuaikan stok ${product.name}`}
						description="Perubahan dicatat sebagai pergerakan baru di buku stok dan masuk Audit."
						action="?/adjustStock"
						submitLabel="Simpan penyesuaian"
					>
						{#snippet fields()}
							<input type="hidden" name="productId" value={product.id} />
							<Field label="Jenis" id={`jenis-${product.id}`}>
								<Select id={`jenis-${product.id}`} name="direction" required>
									<option value="tambah">Tambah stok</option>
									<option value="kurang">Kurangi stok</option>
									<option value="rusak">Barang rusak</option>
								</Select>
							</Field>
							<Field label={`Jumlah (${product.unit})`} id={`qty-${product.id}`}>
								<Input
									id={`qty-${product.id}`}
									name="qty"
									inputmode="decimal"
									required
									pattern="\d{'{1,11}'}([.,]\d{'{1,3}'})?"
									placeholder="Contoh: 12"
								/>
							</Field>
							<Field label="Catatan (opsional)" id={`catatan-${product.id}`}>
								<Input id={`catatan-${product.id}`} name="note" maxlength={300} />
							</Field>
						{/snippet}
					</ActionSheet>
				</div>
			</li>
		{/each}
	</ul>
</ModulePage>

{#snippet addProduct()}
	<ActionSheet
		label="Tambah produk"
		icon={Plus}
		title="Tambah produk"
		description="Produk baru dimulai dengan stok nol. Isi stok awal lewat Sesuaikan."
		action="?/createProduct"
		submitLabel="Simpan produk"
	>
		{#snippet fields()}
			<Field label="Nama produk" id="nama-produk">
				<Input id="nama-produk" name="name" required maxlength={120} />
			</Field>
			<Field label="SKU (opsional)" id="sku-produk">
				<Input id="sku-produk" name="sku" maxlength={60} />
			</Field>
			<Field label="Satuan" id="satuan-produk" hint="Contoh: pcs, kg, meter.">
				<Input id="satuan-produk" name="unit" value="pcs" maxlength={20} />
			</Field>
			<Field label="Stok minimum (opsional)" id="min-produk">
				<Input id="min-produk" name="minStock" inputmode="decimal" placeholder="0" />
			</Field>
			<Field label="Jumlah pesan ulang (opsional)" id="reorder-produk">
				<Input id="reorder-produk" name="reorderQty" inputmode="decimal" placeholder="0" />
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}
