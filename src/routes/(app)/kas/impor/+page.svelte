<script lang="ts">
	import { resolve } from '$app/paths';
	import FileSpreadsheet from '@lucide/svelte/icons/file-spreadsheet';
	import Upload from '@lucide/svelte/icons/upload';
	import {
		MAX_IMPORT_BYTES,
		MAX_IMPORT_ROWS,
		importBatchStatusClasses,
		importBatchStatusLabels,
		importRowStatusClasses,
		importRowStatusLabels,
		parseDelimitedText,
		suggestCashColumnMapping,
		type CashColumnMapping
	} from '#lib/cash/import.js';
	import ActionForm from '#lib/components/forms/ActionForm.svelte';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { formatDateTime, formatRupiah } from '#lib/format.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let showUpload = $state(false);
	let accountId = $state('');
	let fileName = $state('');
	let csvText = $state('');
	let headers = $state<string[]>([]);
	let rowCount = $state(0);
	let fileError = $state('');
	let mapping = $state<CashColumnMapping>({
		trxDate: '',
		description: '',
		amount: '',
		creditIn: '',
		debitOut: '',
		externalRef: ''
	});

	$effect(() => {
		if (!accountId && data.accounts.length > 0) accountId = data.accounts[0].id;
	});

	const hasAnyData = $derived(data.batches.length > 0 || showUpload);
	const activeBatch = $derived(data.activeBatch);

	const shortDate = (value: string) =>
		new Intl.DateTimeFormat('id-ID', {
			day: 'numeric',
			month: 'short',
			year: 'numeric',
			timeZone: 'UTC'
		}).format(new Date(`${value}T00:00:00Z`));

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
		headers = parsed.headers;
		rowCount = parsed.rows.length;
		mapping = suggestCashColumnMapping(parsed.headers);
		showUpload = true;
	}

	function resetUpload() {
		showUpload = false;
		fileName = '';
		csvText = '';
		headers = [];
		rowCount = 0;
		fileError = '';
	}
</script>

<ModulePage
	title="Impor mutasi rekening"
	description="Unggah CSV/TSV mutasi bank atau kas, petakan kolom, dan simpan ke Belum dikategorikan."
	emptyTitle="Belum ada impor mutasi"
	emptyDescription="Unggah berkas CSV atau TSV mutasi rekening (maks 2 MB, 500 baris) untuk dicocokkan tanpa mengubah saldo otomatis."
	icon={FileSpreadsheet}
	hasData={hasAnyData}
>
	{#snippet actions()}
		{#if data.accounts.length > 0}
			<Button type="button" class="h-11" onclick={() => (showUpload = true)}>
				<Upload class="size-4" />
				Unggah CSV/TSV
			</Button>
		{/if}
	{/snippet}
	{#snippet emptyAction()}
		{#if data.accounts.length > 0}
			<Button type="button" class="h-11" onclick={() => (showUpload = true)}>
				<Upload class="size-4" />
				Unggah CSV/TSV
			</Button>
		{:else}
			<Button href={resolve('/(app)/kas')} class="h-11">Buat rekening kas dulu</Button>
		{/if}
	{/snippet}

	<SavedNotice done={form?.done} />

	{#if showUpload}
		<section class="flex flex-col gap-4 rounded-xl border bg-card p-4">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<div>
					<h2 class="text-base font-medium">Unggah & petakan kolom mutasi</h2>
					<p class="text-xs text-muted-foreground md:hidden">
						Untuk file dengan banyak kolom, menyusun pemetaan paling nyaman di layar desktop.
					</p>
				</div>
				<Button type="button" variant="ghost" class="h-11" onclick={resetUpload}>Tutup</Button>
			</div>

			<div class="grid gap-3 md:grid-cols-2">
				<Field label="Rekening tujuan" id="kas-impor-rekening">
					<Select id="kas-impor-rekening" bind:value={accountId} class="h-11 text-base md:text-sm">
						{#each data.accounts as acc (acc.id)}
							<option value={acc.id}>{acc.name}</option>
						{/each}
					</Select>
				</Field>
				<Field label="Pilih berkas CSV/TSV (maks 2 MB, 500 baris)" id="kas-impor-berkas">
					<input
						id="kas-impor-berkas"
						type="file"
						accept=".csv,.tsv,text/csv,text/tab-separated-values"
						onchange={onFileSelected}
						class="flex h-11 w-full rounded-md border border-input bg-transparent px-3 py-2 text-base md:text-sm"
					/>
				</Field>
			</div>

			{#if fileError}
				<p
					class="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
				>
					{fileError}
				</p>
			{/if}

			{#if headers.length > 0 && accountId}
				<p class="text-xs text-muted-foreground">
					Berkas <strong>{fileName}</strong>: {rowCount} baris terbaca. Isi kolom bertanda (*) atau pilih
					sepasang kolom Masuk & Keluar.
				</p>

				<div class="grid gap-3 md:grid-cols-3">
					<Field label="Kolom Tanggal *" id="map-date">
						<Select id="map-date" bind:value={mapping.trxDate} class="h-11 text-base md:text-sm">
							<option value="">— Pilih —</option>
							{#each headers as h (h)}
								<option value={h}>{h}</option>
							{/each}
						</Select>
					</Field>
					<Field label="Kolom Keterangan *" id="map-desc">
						<Select
							id="map-desc"
							bind:value={mapping.description}
							class="h-11 text-base md:text-sm"
						>
							<option value="">— Pilih —</option>
							{#each headers as h (h)}
								<option value={h}>{h}</option>
							{/each}
						</Select>
					</Field>
					<Field label="Kolom Referensi (opsional)" id="map-ref">
						<Select id="map-ref" bind:value={mapping.externalRef} class="h-11 text-base md:text-sm">
							<option value="">— Tidak ada —</option>
							{#each headers as h (h)}
								<option value={h}>{h}</option>
							{/each}
						</Select>
					</Field>
					<Field label="Kolom Jumlah (+/- tunggal)" id="map-amount">
						<Select id="map-amount" bind:value={mapping.amount} class="h-11 text-base md:text-sm">
							<option value="">— Tidak pakai —</option>
							{#each headers as h (h)}
								<option value={h}>{h}</option>
							{/each}
						</Select>
					</Field>
					<Field label="Kolom Masuk (Kredit)" id="map-in">
						<Select id="map-in" bind:value={mapping.creditIn} class="h-11 text-base md:text-sm">
							<option value="">— Tidak pakai —</option>
							{#each headers as h (h)}
								<option value={h}>{h}</option>
							{/each}
						</Select>
					</Field>
					<Field label="Kolom Keluar (Debet)" id="map-out">
						<Select id="map-out" bind:value={mapping.debitOut} class="h-11 text-base md:text-sm">
							<option value="">— Tidak pakai —</option>
							{#each headers as h (h)}
								<option value={h}>{h}</option>
							{/each}
						</Select>
					</Field>
				</div>

				<ActionForm
					action="?/create"
					submitLabel="Buat pratinjau impor"
					oncancel={resetUpload}
					onsuccess={resetUpload}
				>
					{#snippet fields()}
						<input type="hidden" name="accountId" value={accountId} />
						<input type="hidden" name="fileName" value={fileName} />
						<input type="hidden" name="csvText" value={csvText} />
						<input type="hidden" name="colTrxDate" value={mapping.trxDate} />
						<input type="hidden" name="colDescription" value={mapping.description} />
						<input type="hidden" name="colExternalRef" value={mapping.externalRef} />
						<input type="hidden" name="colAmount" value={mapping.amount} />
						<input type="hidden" name="colCreditIn" value={mapping.creditIn} />
						<input type="hidden" name="colDebitOut" value={mapping.debitOut} />
					{/snippet}
				</ActionForm>
			{/if}
		</section>
	{/if}

	{#if activeBatch}
		<section class="flex flex-col gap-4 rounded-xl border bg-card p-4">
			<div class="flex flex-wrap items-start justify-between gap-3">
				<div>
					<div class="flex items-center gap-2">
						<h2 class="text-base font-medium">{activeBatch.fileName}</h2>
						<span
							class="inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium {importBatchStatusClasses[
								activeBatch.status
							]}"
						>
							{importBatchStatusLabels[activeBatch.status]}
						</span>
					</div>
					<p class="text-xs text-muted-foreground">
						{activeBatch.accountName} · {activeBatch.totalRows} baris · {activeBatch.validRows}
						siap · {activeBatch.skippedRows} duplikat · {activeBatch.errorRows} galat
						{#if activeBatch.importedCount > 0}
							· {activeBatch.importedCount} diimpor
						{/if}
					</p>
				</div>
				{#if activeBatch.status === 'draf'}
					<div class="flex flex-wrap gap-2">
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
								<p class="text-sm text-muted-foreground">
									Draf impor tidak lagi aktif dan tidak bisa dikomit.
								</p>
							{/snippet}
						</ActionSheet>
						{#if activeBatch.validRows > 0}
							<ActionSheet
								label="Impor ke Belum dikategorikan"
								title={`Impor ${activeBatch.fileName}`}
								description={`${activeBatch.validRows} baris siap masuk ke tab Belum dikategorikan sebagai draf.`}
								action="?/commit"
								submitLabel="Konfirmasi impor"
							>
								{#snippet fields()}
									<input type="hidden" name="batchId" value={activeBatch.id} />
									<p class="text-sm text-muted-foreground">
										Saldo rekening belum berubah sampai transaksi dikategorikan atau dicocokkan.
									</p>
								{/snippet}
							</ActionSheet>
						{/if}
					</div>
				{/if}
			</div>

			<div class="hidden overflow-x-auto rounded-lg border md:block">
				<table class="w-full text-left text-sm">
					<thead class="border-b bg-muted/40 text-xs text-muted-foreground">
						<tr>
							<th class="px-3 py-2 font-medium">Baris</th>
							<th class="px-3 py-2 font-medium">Tanggal</th>
							<th class="px-3 py-2 font-medium">Keterangan & Ref</th>
							<th class="px-3 py-2 text-right font-medium">Masuk / Keluar</th>
							<th class="px-3 py-2 font-medium">Status</th>
						</tr>
					</thead>
					<tbody class="divide-y">
						{#each activeBatch.rows as row (row.id)}
							<tr>
								<td class="px-3 py-2 tabular-nums">#{row.rowNo}</td>
								<td class="px-3 py-2 whitespace-nowrap">
									{row.trxDate ? shortDate(row.trxDate) : '—'}
								</td>
								<td class="px-3 py-2">
									<div>{row.description ?? '—'}</div>
									{#if row.externalRef}
										<div class="text-xs text-muted-foreground">Ref {row.externalRef}</div>
									{/if}
								</td>
								<td class="px-3 py-2 text-right whitespace-nowrap tabular-nums">
									{#if row.amountIdr && row.direction}
										{row.direction === 'masuk' ? '+' : '–'} {formatRupiah(row.amountIdr)}
									{:else}
										—
									{/if}
								</td>
								<td class="px-3 py-2">
									<span
										class="inline-flex rounded-full px-2 py-0.5 text-xs font-medium {importRowStatusClasses[
											row.rowStatus
										]}"
									>
										{importRowStatusLabels[row.rowStatus]}
									</span>
									{#if row.errorReason}
										<p class="mt-0.5 text-xs text-muted-foreground">{row.errorReason}</p>
									{/if}
								</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>

			<ul class="flex flex-col gap-2 md:hidden">
				{#each activeBatch.rows as row (row.id)}
					<li class="flex flex-col gap-1 rounded-lg border p-3">
						<div class="flex items-start justify-between gap-2">
							<span class="text-xs text-muted-foreground">
								Baris #{row.rowNo} · {row.trxDate ? shortDate(row.trxDate) : '—'}
							</span>
							<span
								class="inline-flex rounded-full px-2 py-0.5 text-xs font-medium {importRowStatusClasses[
									row.rowStatus
								]}"
							>
								{importRowStatusLabels[row.rowStatus]}
							</span>
						</div>
						<p class="text-sm font-medium">{row.description ?? '—'}</p>
						<p class="text-sm tabular-nums">
							{#if row.amountIdr && row.direction}
								{row.direction === 'masuk' ? '+' : '–'} {formatRupiah(row.amountIdr)}
							{:else}
								Nominal tidak valid
							{/if}
						</p>
						{#if row.errorReason}
							<p class="text-xs text-muted-foreground">{row.errorReason}</p>
						{/if}
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	{#if data.batches.length > 0}
		<section class="flex flex-col gap-2">
			<h2 class="text-sm font-medium text-muted-foreground">
				Riwayat impor mutasi ({data.batches.length})
			</h2>
			<ul class="flex flex-col divide-y rounded-xl border bg-card">
				{#each data.batches as batch (batch.id)}
					<li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
						<div class="min-w-0">
							<a
								href={resolve(`/(app)/kas/impor?batch=${batch.id}`)}
								class="font-medium hover:underline"
							>
								{batch.fileName}
							</a>
							<p class="text-xs text-muted-foreground">
								{batch.accountName} · {formatDateTime(batch.createdAt)} · {batch.importedCount}/{batch.totalRows}
								diimpor
							</p>
						</div>
						<span
							class="inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium {importBatchStatusClasses[
								batch.status
							]}"
						>
							{importBatchStatusLabels[batch.status]}
						</span>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</ModulePage>
