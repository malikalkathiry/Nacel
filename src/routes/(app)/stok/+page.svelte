<script lang="ts">
	import { resolve } from '$app/paths';
	import ArchiveRestore from '@lucide/svelte/icons/archive-arrow-up';
	import Package from '@lucide/svelte/icons/package';
	import Plus from '@lucide/svelte/icons/plus';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import StokCsvImportDialog from '#lib/components/stok/StokCsvImportDialog.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import { formatRupiah } from '#lib/format.js';
	import { locationPaths as locationPathsOf } from '#lib/locations.js';
	import HoverGlide from '#lib/components/HoverGlide.svelte';
	import { HoverHighlight } from '#lib/hover-highlight.svelte.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const rowGlide = new HoverHighlight();

	const formatQuantity = (value: string) =>
		new Intl.NumberFormat('id-ID', { maximumFractionDigits: 3 }).format(Number(value));
	type Product = PageProps['data']['products'][number];
	const filters = [
		['semua', 'Semua'],
		['tersedia', 'Tersedia'],
		['menipis', 'Menipis'],
		['habis', 'Habis'],
		['kedaluwarsa', 'Kedaluwarsa']
	] as const;
	let filter = $state<(typeof filters)[number][0]>('semua');

	const isLow = (product: Product) =>
		Number(product.minStock) > 0 && Number(product.quantityAvailable) <= Number(product.minStock);
	const bucketsOf = (productId: string) => data.buckets.filter((b) => b.productId === productId);
	const bucketLabel = (bucket: {
		locationId: string | null;
		batch: string | null;
		expiresOn: string | null;
	}) =>
		[
			bucket.locationId ? locationPaths.get(bucket.locationId) : null,
			bucket.batch ? `Batch ${bucket.batch}` : null,
			bucket.expiresOn ? `Kedaluwarsa ${formatDate(bucket.expiresOn)}` : null
		]
			.filter(Boolean)
			.join(' · ') || 'Tanpa lokasi';
	const countRows = (productId: string) => {
		const buckets = bucketsOf(productId);
		return buckets.length > 0
			? buckets
			: [{ locationId: null, batch: null, expiresOn: null, quantityOnHand: '0' }];
	};
	const matches = (product: Product) =>
		filter === 'semua' ||
		(filter === 'tersedia' && Number(product.quantityAvailable) > 0) ||
		(filter === 'menipis' && isLow(product)) ||
		(filter === 'habis' && Number(product.quantityAvailable) <= 0) ||
		(filter === 'kedaluwarsa' && bucketsOf(product.id).some((b) => b.expired));
	const locationPaths = $derived(locationPathsOf(data.locations));
	const visible = $derived(data.products.filter(matches));
	const existingSkus = $derived(data.products.map((p) => p.sku ?? '').filter(Boolean));
	const existingNames = $derived(data.products.map((p) => p.name));
	const formatDate = (value: string) =>
		new Date(`${value}T00:00:00`).toLocaleDateString('id-ID', { dateStyle: 'medium' });
</script>

<ModulePage
	done={form?.done}
	title="Stok & pembelian"
	description="Produk, stok, pemasok, dan pesanan pembelian."
	emptyTitle="Belum ada produk"
	emptyDescription="Tambahkan produk pertamamu, atau minta agen mencatatnya."
	agentRequest={{ label: 'Minta agen mencatat produk', prompt: 'Catat produk baru: ' }}
	icon={Package}
	hasData={true}
>
	{#snippet actions()}
		<StokCsvImportDialog
			mode="products"
			action="?/importProducts"
			existingKeys={existingSkus}
			{existingNames}
		/>
		{@render addLocation()}
		{@render addProduct()}
	{/snippet}
	{#snippet emptyAction()}
		<div class="flex flex-wrap gap-2">
			<StokCsvImportDialog
				mode="products"
				action="?/importProducts"
				existingKeys={existingSkus}
				{existingNames}
			/>
			{@render addProduct()}
		</div>
	{/snippet}

	{#if data.archived}
		<section class="flex flex-col gap-2">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<h2 class="text-sm font-medium text-muted-foreground">
					Produk diarsipkan ({data.archivedProducts.length})
				</h2>
				<Button variant="ghost" size="sm" class="h-11" href={resolve('/(app)/stok')}>
					Kembali ke produk aktif
				</Button>
			</div>
			{#if data.archivedProducts.length === 0}
				<p class="rounded-xl border border-dashed bg-card px-4 py-6 text-sm text-muted-foreground">
					Tidak ada produk yang diarsipkan.
				</p>
			{:else}
				<ul class="flex flex-col divide-y rounded-xl border bg-card">
					{#each data.archivedProducts as product (product.id)}
						<li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
							<div class="flex min-w-0 flex-col gap-0.5">
								<span class="font-medium">{product.name}</span>
								<span class="text-xs text-muted-foreground">
									{product.sku ? `SKU ${product.sku}` : 'Tanpa SKU'} · {product.unit}
								</span>
							</div>
							{@render restoreProduct(product)}
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	{:else}
		{#if data.archivedCount > 0}
			<div class="mb-3 flex justify-end">
				<Button variant="ghost" size="sm" class="h-11" href={`${resolve('/(app)/stok')}?arsip=1`}>
					Diarsipkan ({data.archivedCount})
				</Button>
			</div>
		{/if}
		{#if data.products.length > 0}
			<div class="mb-3 flex flex-wrap gap-2" role="group" aria-label="Saring stok">
				{#each filters as [value, label] (value)}
					<Button
						class="h-11"
						size="sm"
						variant={filter === value ? 'default' : 'outline'}
						aria-pressed={filter === value}
						onclick={() => (filter = value)}
					>
						{label}
					</Button>
				{/each}
			</div>
		{/if}
		{#if data.locations.length > 0}
			<p class="mb-3 text-xs text-muted-foreground">
				Lokasi: {[...locationPaths.values()].join(', ')}
			</p>
		{/if}
		<div class="relative hidden overflow-x-auto rounded-xl border bg-card md:block">
			<HoverGlide highlight={rowGlide} class="bg-row-hover" />
			<table class="relative w-full text-left text-sm">
				<thead class="border-b bg-muted/40 text-xs text-muted-foreground">
					<tr>
						<th class="px-4 py-3 font-medium">Nama produk</th>
						<th class="px-4 py-3 font-medium">SKU</th>
						<th class="px-4 py-3 font-medium">Harga jual</th>
						<th class="px-4 py-3 font-medium">Lokasi &amp; batch</th>
						<th class="px-4 py-3 text-right font-medium">Stok fisik</th>
						<th class="px-4 py-3 font-medium">Status</th>
						<th class="px-4 py-3 text-right font-medium">Aksi</th>
					</tr>
				</thead>
				<tbody class="divide-y" data-glide onmouseleave={rowGlide.hide} onfocusout={rowGlide.hide}>
					{#if visible.length === 0}
						<tr>
							<td colspan="7" class="px-4 py-10 text-center text-sm text-muted-foreground">
								{data.products.length === 0
									? 'Belum ada produk. Tambahkan produk, impor CSV, atau minta agen mencatatnya untuk mengisi kolom di atas.'
									: 'Tidak ada produk pada saringan ini.'}
							</td>
						</tr>
					{:else}
						{#each visible as product (product.id)}
							<tr onmouseenter={rowGlide.move} onfocusin={rowGlide.move}>
								<td class="px-4 py-3 font-medium">{product.name}</td>
								<td class="px-4 py-3 whitespace-nowrap text-muted-foreground">
									{product.sku ?? '—'}
								</td>
								<td class="px-4 py-3 tabular-nums">
									{product.sellPriceIdr === null ? '—' : formatRupiah(product.sellPriceIdr)}
								</td>
								<td class="px-4 py-3 text-xs text-muted-foreground">
									{#if bucketsOf(product.id).length === 0}
										—
									{:else}
										<div class="flex flex-col gap-0.5">
											{#each bucketsOf(product.id) as bucket, index (index)}
												<span class={bucket.expired ? 'text-destructive' : ''}>
													{[
														bucket.locationId ? locationPaths.get(bucket.locationId) : null,
														bucket.batch ? `Batch ${bucket.batch}` : null,
														bucket.expiresOn ? `Kedaluwarsa ${formatDate(bucket.expiresOn)}` : null
													]
														.filter(Boolean)
														.join(' · ') || 'Tanpa lokasi'}: {formatQuantity(bucket.quantityOnHand)}
												</span>
											{/each}
										</div>
									{/if}
								</td>
								<td class="px-4 py-3 text-right font-medium whitespace-nowrap tabular-nums">
									{formatQuantity(product.quantityOnHand)}
									{product.unit}
									<span class="block text-xs font-normal text-muted-foreground">
										Dialokasikan {formatQuantity(product.quantityAllocated)} · Tersedia
										{formatQuantity(product.quantityAvailable)}
									</span>
								</td>
								<td class="px-4 py-3">
									{#if Number(product.quantityOnHand) <= 0}
										<span class="text-xs font-medium text-destructive">Habis</span>
									{:else if Number(product.quantityAvailable) <= 0}
										<span class="text-xs font-medium text-destructive">Teralokasi semua</span>
									{:else if isLow(product)}
										<span class="text-xs font-medium text-destructive">Menipis</span>
									{:else}
										<span class="text-xs text-muted-foreground">Tersedia</span>
									{/if}
								</td>
								<td class="px-4 py-3">
									<div class="flex justify-end gap-2">
										{@render productActions(product)}
									</div>
								</td>
							</tr>
						{/each}
					{/if}
				</tbody>
			</table>
		</div>

		{#if visible.length === 0}
			<p
				class="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground md:hidden"
			>
				{data.products.length === 0
					? 'Belum ada produk. Tambahkan produk pertamamu.'
					: 'Tidak ada produk pada saringan ini.'}
			</p>
		{:else}
			<ul class="flex flex-col divide-y rounded-xl border bg-card md:hidden">
				{#each visible as product (product.id)}
					<li class="flex flex-col gap-2.5 px-4 py-3">
						<div class="flex items-start justify-between gap-3">
							<div class="flex min-w-0 flex-col">
								<span class="truncate font-medium">{product.name}</span>
								<span class="text-xs text-muted-foreground">
									{product.sku ? `SKU ${product.sku}` : 'Tanpa SKU'} · {product.sellPriceIdr ===
									null
										? 'Harga jual belum diisi'
										: `Harga jual ${formatRupiah(product.sellPriceIdr)}`}
								</span>
								{#each bucketsOf(product.id) as bucket, index (index)}
									<span
										class={[
											'text-xs',
											bucket.expired ? 'text-destructive' : 'text-muted-foreground'
										]}
									>
										{[
											bucket.locationId ? locationPaths.get(bucket.locationId) : null,
											bucket.batch ? `Batch ${bucket.batch}` : null,
											bucket.expiresOn ? `Kedaluwarsa ${formatDate(bucket.expiresOn)}` : null
										]
											.filter(Boolean)
											.join(' · ') || 'Tanpa lokasi'}: {formatQuantity(bucket.quantityOnHand)}
									</span>
								{/each}
							</div>
							<div class="flex shrink-0 flex-col items-end">
								<span class="font-medium whitespace-nowrap tabular-nums">
									{formatQuantity(product.quantityOnHand)}
									{product.unit}
								</span>
								<span class="text-xs whitespace-nowrap text-muted-foreground">
									Dialokasikan {formatQuantity(product.quantityAllocated)} · Tersedia
									{formatQuantity(product.quantityAvailable)}
								</span>
								{#if Number(product.quantityOnHand) <= 0}
									<span class="text-xs font-medium text-destructive">Habis</span>
								{:else if Number(product.quantityAvailable) <= 0}
									<span class="text-xs font-medium text-destructive">Teralokasi semua</span>
								{:else if isLow(product)}
									<span class="text-xs font-medium text-destructive">Menipis</span>
								{/if}
							</div>
						</div>
						<div class="flex flex-wrap gap-2">
							{@render productActions(product)}
						</div>
					</li>
				{/each}
			</ul>
		{/if}
	{/if}
</ModulePage>

{#snippet productActions(product: Product)}
	<ActionSheet
		label="Harga jual"
		variant="outline"
		size="sm"
		title={`Harga jual ${product.name}`}
		description="Dipakai Studio poster. Poster yang sudah dirender dengan harga lama harus dirender ulang."
		action="?/setSellPrice"
		submitLabel="Simpan harga"
	>
		{#snippet fields()}
			<input type="hidden" name="productId" value={product.id} />
			<Field label="Harga jual (Rp)" id={`harga-jual-${product.id}`}>
				<Input
					id={`harga-jual-${product.id}`}
					name="sellPriceIdr"
					inputmode="numeric"
					required
					value={product.sellPriceIdr ?? ''}
				/>
			</Field>
		{/snippet}
	</ActionSheet>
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
			{#if data.locations.length > 0}
				<Field label="Lokasi (opsional)" id={`lokasi-${product.id}`}>
					<Select id={`lokasi-${product.id}`} name="locationId">
						<option value="">Tanpa lokasi</option>
						{#each data.locations as location (location.id)}
							<option value={location.id}>{locationPaths.get(location.id)}</option>
						{/each}
					</Select>
				</Field>
			{/if}
			<Field label="Batch (opsional)" id={`batch-${product.id}`}>
				<Input id={`batch-${product.id}`} name="batch" maxlength={60} />
			</Field>
			<Field label="Kedaluwarsa (opsional)" id={`exp-${product.id}`}>
				<Input id={`exp-${product.id}`} name="expiresOn" type="date" />
			</Field>
			<Field label="Catatan (wajib untuk barang rusak)" id={`catatan-${product.id}`}>
				<Input id={`catatan-${product.id}`} name="note" maxlength={300} />
			</Field>
		{/snippet}
	</ActionSheet>
	<ActionSheet
		label="Opname"
		variant="outline"
		size="sm"
		title={`Opname ${product.name}`}
		description="Isi hasil hitung fisik per lokasi dan batch. Hanya baris yang diisi dan berbeda dari stok sistem yang dicatat, lalu menunggu persetujuanmu."
		action="?/countStock"
		submitLabel="Simpan hasil hitung"
	>
		{#snippet fields()}
			<input type="hidden" name="productId" value={product.id} />
			{#each countRows(product.id) as row, index (index)}
				<input type="hidden" name="systemQty" value={row.quantityOnHand} />
				<input type="hidden" name="locationId" value={row.locationId ?? ''} />
				<input type="hidden" name="batch" value={row.batch ?? ''} />
				<input type="hidden" name="expiresOn" value={row.expiresOn ?? ''} />
				<Field
					label={`${bucketLabel(row)}: sistem ${formatQuantity(row.quantityOnHand)} ${product.unit}`}
					id={`opname-${product.id}-${index}`}
				>
					<Input
						id={`opname-${product.id}-${index}`}
						name="countedQty"
						inputmode="decimal"
						placeholder="Hasil hitung"
					/>
				</Field>
			{/each}
			<Field label="Catatan (opsional)" id={`opname-catatan-${product.id}`}>
				<Input id={`opname-catatan-${product.id}`} name="note" maxlength={300} />
			</Field>
		{/snippet}
	</ActionSheet>
	<ActionSheet
		label="Transfer"
		variant="outline"
		size="sm"
		title={`Pindahkan stok ${product.name}`}
		description="Memindahkan stok antar lokasi dengan dua catatan sekaligus. Total stok tidak berubah. Untuk barang dalam perjalanan, pindahkan ke lokasi transit lalu pindahkan lagi."
		action="?/transferStock"
		submitLabel="Pindahkan stok"
	>
		{#snippet fields()}
			<input type="hidden" name="productId" value={product.id} />
			<Field label="Dari" id={`dari-${product.id}`}>
				<Select id={`dari-${product.id}`} name="fromLocationId">
					<option value="">Tanpa lokasi</option>
					{#each data.locations as location (location.id)}
						<option value={location.id}>{locationPaths.get(location.id)}</option>
					{/each}
				</Select>
			</Field>
			<Field label="Ke" id={`ke-${product.id}`}>
				<Select id={`ke-${product.id}`} name="toLocationId">
					<option value="">Tanpa lokasi</option>
					{#each data.locations as location (location.id)}
						<option value={location.id}>
							{locationPaths.get(location.id)}{location.sellable ? '' : ' (tidak untuk dijual)'}
						</option>
					{/each}
				</Select>
			</Field>
			<Field label={`Jumlah (${product.unit})`} id={`transfer-qty-${product.id}`}>
				<Input
					id={`transfer-qty-${product.id}`}
					name="qty"
					inputmode="decimal"
					required
					placeholder="Contoh: 5"
				/>
			</Field>
			<Field label="Batch (opsional)" id={`transfer-batch-${product.id}`}>
				<Input id={`transfer-batch-${product.id}`} name="batch" maxlength={60} />
			</Field>
			<Field label="Kedaluwarsa (opsional)" id={`transfer-exp-${product.id}`}>
				<Input id={`transfer-exp-${product.id}`} name="expiresOn" type="date" />
			</Field>
			<Field label="Catatan (opsional)" id={`transfer-catatan-${product.id}`}>
				<Input id={`transfer-catatan-${product.id}`} name="note" maxlength={300} />
			</Field>
		{/snippet}
	</ActionSheet>
	<ActionSheet
		label="Arsipkan"
		variant="outline"
		size="sm"
		title={`Arsipkan ${product.name}`}
		description="Produk akan diarsipkan dan disembunyikan dari daftar aktif. Riwayat stok, PO, dan penjualan tetap aman."
		action="?/archiveProduct"
		submitLabel="Arsipkan produk"
	>
		{#snippet fields()}
			<input type="hidden" name="productId" value={product.id} />
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet restoreProduct(product: (typeof data.archivedProducts)[number])}
	<ActionSheet
		label="Pulihkan"
		icon={ArchiveRestore}
		variant="outline"
		size="sm"
		title={`Pulihkan ${product.name}?`}
		description="Produk muncul lagi di daftar aktif dan bisa dipilih di PO dan pesanan baru. SKU-nya kembali dipakai produk ini. Tercatat di Audit."
		action="?/restoreProduct"
		submitLabel="Pulihkan produk"
	>
		{#snippet fields()}
			<input type="hidden" name="productId" value={product.id} />
		{/snippet}
	</ActionSheet>
{/snippet}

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
			<Field label="Harga jual (opsional, Rp)" id="harga-jual-produk">
				<Input id="harga-jual-produk" name="sellPriceIdr" inputmode="numeric" />
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet addLocation()}
	<ActionSheet
		label="Tambah lokasi"
		icon={Plus}
		variant="outline"
		title="Tambah lokasi stok"
		description="Gudang, rak, atau tempat lain untuk menyimpan barang."
		action="?/createLocation"
		submitLabel="Simpan lokasi"
	>
		{#snippet fields()}
			<Field label="Nama lokasi" id="nama-lokasi">
				<Input id="nama-lokasi" name="name" required maxlength={80} />
			</Field>
			<label class="flex items-center gap-2 text-sm">
				<input type="checkbox" name="unsellable" value="1" />
				Tidak untuk dijual (karantina atau transit)
			</label>
			{#if data.locations.length > 0}
				<Field label="Berada di dalam (opsional)" id="induk-lokasi">
					<Select id="induk-lokasi" name="parentId">
						<option value="">Lokasi utama</option>
						{#each data.locations as location (location.id)}
							<option value={location.id}>{locationPaths.get(location.id)}</option>
						{/each}
					</Select>
				</Field>
			{/if}
		{/snippet}
	</ActionSheet>
{/snippet}
