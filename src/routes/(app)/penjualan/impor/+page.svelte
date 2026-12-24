<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import FileSpreadsheet from '@lucide/svelte/icons/file-spreadsheet';
	import Upload from '@lucide/svelte/icons/upload';
	import ActionForm from '#lib/components/forms/ActionForm.svelte';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { formatDateTime, formatRupiah } from '#lib/format.js';
	import {
		MAX_IMPORT_BYTES,
		MAX_IMPORT_ROWS,
		importBatchStatusClasses,
		importBatchStatusLabels,
		importChannels,
		importRowStatusClasses,
		importRowStatusLabels,
		parseDelimitedText,
		suggestColumnMapping,
		type ColumnMapping
	} from '#lib/sales/import.js';
	import { salesChannelLabels, type SalesChannel } from '#lib/sales/orders.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let showUpload = $state(false);
	let channel = $state('shopee');
	let fileName = $state('');
	let csvText = $state('');
	let headers = $state<string[]>([]);
	let rowCount = $state(0);
	let fileError = $state('');
	let mapping = $state<ColumnMapping>({
		externalRef: '',
		orderedOn: '',
		buyerName: '',
		buyerPhone: '',
		buyerHandle: '',
		sku: '',
		productName: '',
		qty: '',
		unitPriceIdr: '',
		status: ''
	});
	let rawRows = $state.raw<string[][]>([]);
	let skipChecked = $state<string[]>([]);
	let commitMode = $state<'menunggu' | 'terkirim_potong_stok'>('menunggu');

	const hasAnyData = $derived(data.batches.length > 0 || showUpload);
	const activeBatch = $derived(data.activeBatch);
	const statusValues = $derived.by(() => {
		const index = headers.indexOf(mapping.status);
		if (index < 0) return [];
		const counts = new Map<string, number>();
		for (const row of rawRows) {
			const value = (row[index] ?? '').trim();
			if (value) counts.set(value, (counts.get(value) ?? 0) + 1);
		}
		return [...counts].map(([value, count]) => ({ value, count }));
	});
	const unmatchedSkus = $derived(
		activeBatch?.status === 'draf'
			? [
					...new Set(
						activeBatch.rows
							.filter((row) => row.errorReason === 'Produk/SKU tidak ditemukan' && row.skuRaw)
							.map((row) => row.skuRaw as string)
					)
				]
			: []
	);

	$effect(() => {
		skipChecked = statusValues
			.filter((item) => /batal|cancel|belum.*bayar|unpaid|gagal|failed/i.test(item.value))
			.map((item) => item.value);
	});

	async function onFileSelected(event: Event) {
		fileError = '';
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		if (file.size > MAX_IMPORT_BYTES) {
			fileError = 'Ukuran berkas melebihi batas 2 MB.';
			return;
		}
		const text = await file.text();
		const parsed = parseDelimitedText(text);
		if (parsed.headers.length === 0 || parsed.rows.length === 0) {
			fileError = 'Berkas tidak berisi baris data.';
			return;
		}
		if (parsed.rows.length > MAX_IMPORT_ROWS) {
			fileError = `Jumlah baris (${parsed.rows.length}) melebihi batas ${MAX_IMPORT_ROWS} baris.`;
			return;
		}
		fileName = file.name.slice(0, 200);
		csvText = text;
		rawRows = parsed.rows;
		headers = parsed.headers;
		rowCount = parsed.rows.length;
		mapping = suggestColumnMapping(parsed.headers);
		showUpload = true;
	}

	function resetUpload() {
		showUpload = false;
		fileName = '';
		csvText = '';
		headers = [];
		rawRows = [];
		rowCount = 0;
		fileError = '';
	}
</script>

<ModulePage
	done={form?.done}
	title="Impor laporan penjualan"
	description="Unggah CSV/TSV laporan Seller Center, petakan kolom, lalu simpan jadi pesanan."
	emptyTitle="Belum ada impor laporan"
	emptyDescription="Unggah berkas CSV atau TSV (maks 2 MB, 500 baris) Pesanan yang sudah pernah diimpor tidak tercatat dua kali."
	icon={FileSpreadsheet}
	hasData={hasAnyData}
>
	{#snippet actions()}
		<Button type="button" class="h-11" onclick={() => (showUpload = true)}>
			<Upload class="size-4" />
			Unggah CSV/TSV
		</Button>
	{/snippet}
	{#snippet emptyAction()}
		<Button type="button" class="h-11" onclick={() => (showUpload = true)}>
			<Upload class="size-4" />
			Unggah CSV/TSV
		</Button>
	{/snippet}

	{#if showUpload}
		<section class="flex flex-col gap-4 rounded-xl border bg-card p-4">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<div>
					<h2 class="text-base font-medium">Unggah & petakan kolom</h2>
					<p class="text-xs text-muted-foreground md:hidden">
						Pemetaan kolom lebih nyaman dikerjakan di layar desktop.
					</p>
				</div>
				<Button type="button" variant="ghost" class="h-11" onclick={resetUpload}>Tutup</Button>
			</div>

			<div class="grid gap-3 md:grid-cols-2">
				<Field label="Kanal marketplace" id="impor-kanal">
					<Select id="impor-kanal" bind:value={channel} class="h-11 text-base md:text-sm">
						{#each importChannels as item (item)}
							<option value={item}>{salesChannelLabels[item]}</option>
						{/each}
					</Select>
				</Field>
				<Field label="Pilih berkas CSV/TSV (maks 2 MB, 500 baris)" id="impor-berkas">
					<input
						id="impor-berkas"
						type="file"
						accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
						class="flex h-11 w-full rounded-md border bg-background px-3 py-2 text-base md:text-sm"
						onchange={onFileSelected}
					/>
				</Field>
			</div>

			{#if fileError}
				<p class="text-sm text-destructive" role="alert">{fileError}</p>
			{/if}

			{#if headers.length > 0}
				<ActionForm
					action="?/create"
					submitLabel={`Buat pratinjau (${rowCount} baris)`}
					oncancel={resetUpload}
					onsuccess={resetUpload}
					class="flex flex-col gap-4 [&_[data-slot=select]]:h-11 [&_[data-slot=select]]:text-base md:[&_[data-slot=select]]:text-sm"
				>
					{#snippet fields()}
						<input type="hidden" name="channel" value={channel} />
						<input type="hidden" name="fileName" value={fileName} />
						<input type="hidden" name="csvText" value={csvText} />

						<p class="text-xs text-muted-foreground">
							Berkas: <strong class="text-foreground">{fileName}</strong> ({rowCount} baris). Petakan
							kolom berkas ke kolom pesanan:
						</p>

						<div class="grid gap-3 md:grid-cols-3">
							<Field label="Ref. pesanan *" id="map-ref">
								<Select id="map-ref" name="colExternalRef" bind:value={mapping.externalRef}>
									<option value="">— Pilih kolom —</option>
									{#each headers as header (header)}
										<option value={header}>{header}</option>
									{/each}
								</Select>
							</Field>
							<Field label="Nama pembeli *" id="map-buyer">
								<Select id="map-buyer" name="colBuyerName" bind:value={mapping.buyerName}>
									<option value="">— Pilih kolom —</option>
									{#each headers as header (header)}
										<option value={header}>{header}</option>
									{/each}
								</Select>
							</Field>
							<Field label="SKU produk *" id="map-sku">
								<Select id="map-sku" name="colSku" bind:value={mapping.sku}>
									<option value="">— Pilih kolom —</option>
									{#each headers as header (header)}
										<option value={header}>{header}</option>
									{/each}
								</Select>
							</Field>
							<Field label="Jumlah *" id="map-qty">
								<Select id="map-qty" name="colQty" bind:value={mapping.qty}>
									<option value="">— Pilih kolom —</option>
									{#each headers as header (header)}
										<option value={header}>{header}</option>
									{/each}
								</Select>
							</Field>
							<Field label="Harga satuan (Rp) *" id="map-price">
								<Select id="map-price" name="colUnitPriceIdr" bind:value={mapping.unitPriceIdr}>
									<option value="">— Pilih kolom —</option>
									{#each headers as header (header)}
										<option value={header}>{header}</option>
									{/each}
								</Select>
							</Field>
							<Field label="Tanggal (YYYY-MM-DD)" id="map-date">
								<Select id="map-date" name="colOrderedOn" bind:value={mapping.orderedOn}>
									<option value="">— Opsional —</option>
									{#each headers as header (header)}
										<option value={header}>{header}</option>
									{/each}
								</Select>
							</Field>
							<Field label="Nomor HP pembeli" id="map-phone">
								<Select id="map-phone" name="colBuyerPhone" bind:value={mapping.buyerPhone}>
									<option value="">— Opsional —</option>
									{#each headers as header (header)}
										<option value={header}>{header}</option>
									{/each}
								</Select>
							</Field>
							<Field label="Akun pembeli di kanal ini" id="map-handle">
								<Select id="map-handle" name="colBuyerHandle" bind:value={mapping.buyerHandle}>
									<option value="">— Opsional —</option>
									{#each headers as header (header)}
										<option value={header}>{header}</option>
									{/each}
								</Select>
							</Field>
							<Field label="Nama produk (mentah)" id="map-prod">
								<Select id="map-prod" name="colProductName" bind:value={mapping.productName}>
									<option value="">— Opsional —</option>
									{#each headers as header (header)}
										<option value={header}>{header}</option>
									{/each}
								</Select>
							</Field>
							<Field label="Status pesanan di kanal" id="map-status">
								<Select id="map-status" name="colStatus" bind:value={mapping.status}>
									<option value="">— Opsional —</option>
									{#each headers as header (header)}
										<option value={header}>{header}</option>
									{/each}
								</Select>
							</Field>
						</div>

						{#if statusValues.length > 0}
							<fieldset class="flex flex-col gap-2 rounded-lg border p-3">
								<legend class="px-1 text-sm font-medium">Status yang dilewati saat impor</legend>
								<p class="text-xs text-muted-foreground">
									Pesanan berstatus ini tidak dibuat. Bila ternyata sudah ada dan masih aktif, baris
									ditandai Berubah.
								</p>
								{#each statusValues as item (item.value)}
									<label class="flex min-h-11 items-center gap-2 text-sm">
										<input
											type="checkbox"
											name="skipStatus"
											value={item.value}
											bind:group={skipChecked}
										/>
										{item.value}
										<span class="text-xs text-muted-foreground">({item.count} baris)</span>
									</label>
								{/each}
							</fieldset>
						{/if}
					{/snippet}
				</ActionForm>
			{/if}
		</section>
	{/if}

	{#if activeBatch}
		<section class="flex flex-col gap-3 rounded-xl border bg-card p-4">
			<div class="flex flex-wrap items-start justify-between gap-3">
				<div class="flex flex-col gap-1">
					<div class="flex flex-wrap items-center gap-2">
						<h2 class="text-base font-medium">{activeBatch.fileName}</h2>
						<span
							class="rounded-full px-2 py-0.5 text-xs font-medium {importBatchStatusClasses[
								activeBatch.status
							]}"
						>
							{importBatchStatusLabels[activeBatch.status] ?? activeBatch.status}
						</span>
					</div>
					<p class="text-xs text-muted-foreground">
						{salesChannelLabels[activeBatch.channel as SalesChannel] ?? activeBatch.channel}
						· Siap/Diimpor: {activeBatch.validRows} · Dilewati: {activeBatch.skippedRows} · Galat:
						{activeBatch.errorRows}
					</p>
				</div>

				{#if activeBatch.status === 'draf'}
					<div class="flex flex-wrap gap-2">
						<ActionSheet
							label="Hitung ulang"
							title={`Hitung ulang ${activeBatch.fileName}`}
							description="Cek ulang semua baris draf setelah pemetaan SKU kanal atau perubahan pesanan."
							action="?/reclassify"
							submitLabel="Hitung ulang"
							variant="outline"
						>
							{#snippet fields()}
								<input type="hidden" name="batchId" value={activeBatch.id} />
								<p class="text-sm">
									Tidak ada pesanan yang dibuat. Hanya status baris yang dihitung ulang.
								</p>
							{/snippet}
						</ActionSheet>

						<ActionSheet
							label="Batalkan draf"
							title={`Batalkan ${activeBatch.fileName}`}
							description="Draf dibatalkan agar berkas yang sama bisa diunggah ulang."
							action="?/cancel"
							submitLabel="Batalkan draf"
							variant="outline"
						>
							{#snippet fields()}
								<input type="hidden" name="batchId" value={activeBatch.id} />
								<p class="text-sm">Tidak ada pesanan yang dibuat dari draf ini.</p>
							{/snippet}
						</ActionSheet>

						<ActionSheet
							label="Impor pesanan siap"
							title={`Komit impor ${activeBatch.fileName}`}
							description="Pilih status awal pesanan yang diimpor. Baris Duplikat dan Galat dilewati otomatis."
							action="?/commit"
							submitLabel="Jalankan impor"
						>
							{#snippet fields()}
								<input type="hidden" name="batchId" value={activeBatch.id} />
								<div class="flex flex-col gap-2">
									<label
										class="flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border p-3"
									>
										<input
											type="radio"
											name="mode"
											value="menunggu"
											bind:group={commitMode}
											class="mt-1"
										/>
										<span class="text-sm">
											<strong class="block">Impor sebagai pesanan menunggu (bawaan)</strong>
											<span class="text-xs text-muted-foreground">
												Membuat pesanan berstatus Menunggu tanpa memotong stok.
											</span>
										</span>
									</label>
									<label
										class="flex min-h-11 cursor-pointer items-start gap-2 rounded-lg border p-3"
									>
										<input
											type="radio"
											name="mode"
											value="terkirim_potong_stok"
											bind:group={commitMode}
											class="mt-1"
										/>
										<span class="text-sm">
											<strong class="block">Impor sebagai terkirim & potong stok</strong>
											<span class="text-xs text-muted-foreground">
												Langsung berstatus Dikirim dan memotong stok FEFO. Dibatalkan penuh bila
												stok kurang.
											</span>
										</span>
									</label>
								</div>
							{/snippet}
						</ActionSheet>
					</div>
				{/if}
			</div>

			{#if unmatchedSkus.length > 0}
				<div class="flex flex-col gap-2 rounded-lg border border-dashed p-3">
					<h3 class="text-sm font-medium">SKU kanal belum dikenal</h3>
					<p class="text-xs text-muted-foreground">
						Pilih produk untuk tiap SKU. Pemetaan tersimpan untuk impor berikutnya. Setelah itu klik
						Hitung ulang.
					</p>
					<ul class="flex flex-col divide-y">
						{#each unmatchedSkus as sku (sku)}
							<li class="flex min-h-11 flex-wrap items-center justify-between gap-2 py-2 text-sm">
								<span class="min-w-0 truncate font-medium">{sku}</span>
								<ActionSheet
									label="Pilih produk"
									title={`Petakan SKU ${sku}`}
									description={`SKU ini di ${salesChannelLabels[activeBatch.channel as SalesChannel] ?? activeBatch.channel} akan dikenali sebagai produk yang kamu pilih.`}
									action="?/mapListing"
									submitLabel="Petakan"
									variant="outline"
								>
									{#snippet fields()}
										<input type="hidden" name="channel" value={activeBatch.channel} />
										<input type="hidden" name="channelSku" value={sku} />
										<Field label="Produk" id={`petakan-${sku}`}>
											<Select
												id={`petakan-${sku}`}
												name="productId"
												class="h-11 text-base md:text-sm"
											>
												{#each data.products as product (product.id)}
													<option value={product.id}>
														{product.name}{product.sku ? ` (${product.sku})` : ''}
													</option>
												{/each}
											</Select>
										</Field>
									{/snippet}
								</ActionSheet>
							</li>
						{/each}
					</ul>
				</div>
			{/if}

			<div class="hidden overflow-x-auto rounded-lg border md:block">
				<table class="w-full text-left text-sm">
					<thead class="border-b bg-muted/40 text-xs text-muted-foreground">
						<tr>
							<th class="px-3 py-2 font-medium">Baris</th>
							<th class="px-3 py-2 font-medium">Ref. kanal</th>
							<th class="px-3 py-2 font-medium">Pembeli</th>
							<th class="px-3 py-2 font-medium">Produk / SKU</th>
							<th class="px-3 py-2 text-right font-medium">Jumlah & Harga</th>
							<th class="px-3 py-2 font-medium">Status</th>
						</tr>
					</thead>
					<tbody class="divide-y">
						{#each activeBatch.rows as row (row.id)}
							<tr>
								<td class="px-3 py-2 text-xs text-muted-foreground tabular-nums">#{row.rowNo}</td>
								<td class="px-3 py-2 font-medium">{row.externalRef ?? '—'}</td>
								<td class="px-3 py-2">
									{row.buyerName ?? '—'}
									{#if row.buyerCensored}
										<span
											class="ml-1 rounded-full bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800 dark:bg-amber-950 dark:text-amber-200"
										>
											Tersensor
										</span>
									{/if}
								</td>
								<td class="px-3 py-2">
									<div>{row.productName ?? row.productNameRaw ?? '—'}</div>
									{#if row.skuRaw}
										<div class="text-xs text-muted-foreground">{row.skuRaw}</div>
									{/if}
								</td>
								<td class="px-3 py-2 text-right tabular-nums">
									{row.qty ?? '—'} × {row.unitPriceIdr != null
										? formatRupiah(row.unitPriceIdr)
										: '—'}
								</td>
								<td class="px-3 py-2">
									<span
										class="inline-block rounded-full px-2 py-0.5 text-xs font-medium {importRowStatusClasses[
											row.rowStatus
										]}"
									>
										{importRowStatusLabels[row.rowStatus] ?? row.rowStatus}
									</span>
									{#if row.errorReason}
										<div class="mt-0.5 text-xs text-muted-foreground">{row.errorReason}</div>
									{/if}
									{#if row.marketplaceStatus}
										<div class="mt-0.5 text-xs text-muted-foreground">
											Status kanal: {row.marketplaceStatus}
										</div>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>

			<ul class="flex flex-col divide-y rounded-lg border md:hidden">
				{#each activeBatch.rows as row (row.id)}
					<li class="flex flex-col gap-1 px-3 py-2.5">
						<div class="flex items-center justify-between gap-2">
							<span class="min-w-0 truncate font-medium">
								{row.externalRef ?? `Baris #${row.rowNo}`}
							</span>
							<span
								class="shrink-0 rounded-full px-2 py-0.5 text-xs font-medium {importRowStatusClasses[
									row.rowStatus
								]}"
							>
								{importRowStatusLabels[row.rowStatus] ?? row.rowStatus}
							</span>
						</div>
						<div class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
							<span class="min-w-0 truncate">{row.skuRaw ?? row.productName ?? '—'}</span>
							<span class="shrink-0 tabular-nums">
								{row.qty ?? '—'} × {row.unitPriceIdr != null ? formatRupiah(row.unitPriceIdr) : '—'}
							</span>
						</div>
						{#if row.errorReason}
							<p class="text-xs text-destructive">{row.errorReason}</p>
						{/if}
						{#if row.marketplaceStatus}
							<p class="text-xs text-muted-foreground">Status kanal: {row.marketplaceStatus}</p>
						{/if}
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if data.listings.length > 0}
		<section class="flex flex-col gap-2">
			<h2 class="text-sm font-medium">Pemetaan SKU kanal</h2>
			<ul class="flex flex-col divide-y rounded-xl border bg-card">
				{#each data.listings as listing (listing.id)}
					<li class="flex min-h-11 flex-wrap items-center justify-between gap-2 px-4 py-2 text-sm">
						<span class="flex min-w-0 flex-col">
							<span class="truncate font-medium">{listing.channelSku}</span>
							<span class="text-xs text-muted-foreground">
								{salesChannelLabels[listing.channel as SalesChannel] ?? listing.channel} → {listing.productName}
								{#if listing.sku}({listing.sku}){/if}
							</span>
						</span>
						<ActionSheet
							label="Lepas"
							title={`Lepas pemetaan ${listing.channelSku}`}
							description="SKU kanal ini tidak lagi dikenali otomatis pada impor berikutnya."
							action="?/unmapListing"
							submitLabel="Lepas pemetaan"
							variant="outline"
						>
							{#snippet fields()}
								<input type="hidden" name="listingId" value={listing.id} />
								<p class="text-sm">Pesanan yang sudah diimpor tidak berubah.</p>
							{/snippet}
						</ActionSheet>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if data.batches.length > 0}
		<section class="flex flex-col gap-2">
			<h2 class="text-sm font-medium">Riwayat batch impor</h2>
			<ul class="flex flex-col divide-y rounded-xl border bg-card">
				{#each data.batches as batch (batch.id)}
					<li>
						<a
							href={resolve(`/(app)/penjualan/impor?batch=${batch.id}`)}
							class="flex min-h-11 flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-muted/50"
						>
							<div class="flex min-w-0 flex-col">
								<span class="truncate font-medium">{batch.fileName}</span>
								<span class="text-xs text-muted-foreground">
									{salesChannelLabels[batch.channel as SalesChannel] ?? batch.channel} ·
									{batch.importedOrders} pesanan · {batch.skippedRows} dilewati · {batch.errorRows}
									galat · {formatDateTime(batch.createdAt, page.data.timezone)}
								</span>
							</div>
							<span
								class="rounded-full px-2 py-0.5 text-xs font-medium {importBatchStatusClasses[
									batch.status
								]}"
							>
								{importBatchStatusLabels[batch.status] ?? batch.status}
							</span>
						</a>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</ModulePage>
