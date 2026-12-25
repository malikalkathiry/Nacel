<script lang="ts">
	import { deserialize } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import Download from '@lucide/svelte/icons/download';
	import FileSpreadsheet from '@lucide/svelte/icons/file-spreadsheet';
	import Upload from '@lucide/svelte/icons/upload';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import * as Dialog from '#lib/components/ui/dialog/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import {
		buildErrorCsv,
		MAX_IMPORT_BYTES,
		MAX_IMPORT_ROWS,
		parseDelimitedText,
		parseProductImportRows,
		parseSupplierImportRows,
		PRODUCT_CSV_TEMPLATE,
		suggestProductColumnMapping,
		suggestSupplierColumnMapping,
		SUPPLIER_CSV_TEMPLATE,
		type DuplicateImportMode,
		type ProductColumnMapping,
		type SupplierColumnMapping
	} from '#lib/catalog/import.js';

	type ServerSummary = {
		imported: number;
		updated: number;
		skipped: number;
		failed: number;
		rows: Array<{ rowNo: number; label: string; status: string; reason?: string }>;
	};

	let {
		mode,
		action,
		existingKeys = [],
		existingNames = [],
		variant = 'outline'
	}: {
		mode: 'products' | 'suppliers';
		action: string;
		existingKeys: string[];
		existingNames?: string[];
		variant?: 'default' | 'outline';
	} = $props();

	let open = $state(false);
	let fileName = $state('');
	let csvText = $state('');
	let fileError = $state('');
	let submitError = $state('');
	let duplicateMode = $state<DuplicateImportMode>('skip');
	let submitting = $state(false);
	let serverResult = $state<{
		done: string;
		summary: ServerSummary | null;
		errorReportRows: Array<{ rowNo: number; label: string; status: string; reason?: string }>;
	} | null>(null);

	let productMap = $state<ProductColumnMapping>({
		sku: '',
		name: '',
		unit: '',
		sellPriceIdr: '',
		initialStock: '',
		minStock: '',
		reorderQty: '',
		locationName: '',
		batch: '',
		expiresOn: ''
	});
	let supplierMap = $state<SupplierColumnMapping>({
		name: '',
		phone: '',
		email: '',
		address: '',
		leadTimeDays: '',
		notes: '',
		instagram: '',
		facebook: '',
		threads: '',
		tiktok: ''
	});

	const existingSet = $derived(new Set(existingKeys.map((k) => k.trim().toLowerCase())));
	const existingNameSet = $derived(new Set(existingNames.map((k) => k.trim().toLowerCase())));
	const parsedTable = $derived(
		csvText.trim() ? parseDelimitedText(csvText) : { headers: [], rows: [], delimiter: ',' }
	);
	const tooManyRows = $derived(parsedTable.rows.length > MAX_IMPORT_ROWS);

	const previewRows = $derived.by(() => {
		if (parsedTable.headers.length === 0 || parsedTable.rows.length === 0 || tooManyRows) return [];
		return mode === 'products'
			? parseProductImportRows(parsedTable, productMap, existingSet, existingNameSet)
			: parseSupplierImportRows(parsedTable, supplierMap, existingSet);
	});

	const readyRows = $derived(
		previewRows.filter(
			(r) =>
				r.data !== null &&
				(r.status === 'siap' || (r.status === 'duplikat' && duplicateMode === 'update'))
		)
	);
	const skippedDuplicateCount = $derived(
		duplicateMode === 'skip' ? previewRows.filter((r) => r.status === 'duplikat').length : 0
	);
	const invalidRows = $derived(previewRows.filter((r) => r.status === 'galat'));

	function applyCsvContent(name: string, text: string) {
		fileError = '';
		submitError = '';
		serverResult = null;
		fileName = name;
		csvText = text;
		const parsed = parseDelimitedText(text);
		if (mode === 'products') {
			productMap = suggestProductColumnMapping(parsed.headers);
		} else {
			supplierMap = suggestSupplierColumnMapping(parsed.headers);
		}
	}

	async function onFileSelected(event: Event) {
		const input = event.currentTarget as HTMLInputElement;
		const file = input.files?.[0];
		if (!file) return;
		if (file.size > MAX_IMPORT_BYTES) {
			fileError = 'Ukuran berkas CSV maksimal 2 MB.';
			return;
		}
		applyCsvContent(file.name, await file.text());
	}

	function downloadTextFile(filename: string, content: string) {
		const blob = new Blob([content], { type: 'text/csv;charset=utf-8' });
		const url = URL.createObjectURL(blob);
		const a = document.createElement('a');
		a.href = url;
		a.download = filename;
		document.body.appendChild(a);
		a.click();
		a.remove();
		URL.revokeObjectURL(url);
	}

	async function submitImport(event: SubmitEvent) {
		event.preventDefault();
		if (submitting || readyRows.length === 0 || tooManyRows) return;
		submitting = true;
		submitError = '';
		serverResult = null;
		try {
			const payloadRows = previewRows.filter((r) => r.data !== null).map((r) => r.data);
			const fd = new FormData();
			fd.set('idempotencyKey', crypto.randomUUID());
			fd.set('payload', JSON.stringify({ duplicateMode, rows: payloadRows }));
			const res = await fetch(action, { method: 'POST', body: fd });
			const result = deserialize(await res.text());
			if (result.type === 'failure') {
				const data = result.data as { message?: string } | undefined;
				submitError = data?.message ?? 'Impor CSV gagal dijalankan.';
				return;
			}
			if (result.type === 'error') {
				submitError = 'Terjadi kesalahan saat mengimpor CSV.';
				return;
			}
			if (result.type === 'success') {
				const data = result.data as
					{ done?: string; importSummary?: ServerSummary | null } | undefined;
				const summary = data?.importSummary ?? null;
				const clientBad = invalidRows.map((r) => ({
					rowNo: r.rowNo,
					label: r.label,
					status: 'galat',
					reason: r.error ?? 'Data tidak valid.'
				}));
				const serverIssues = (summary?.rows ?? []).filter(
					(r) => r.status === 'galat' || r.status === 'dilewati'
				);
				serverResult = {
					done: data?.done ?? 'Impor CSV selesai.',
					summary,
					errorReportRows: [...clientBad, ...serverIssues].sort((a, b) => a.rowNo - b.rowNo)
				};
				await invalidateAll();
			}
		} finally {
			submitting = false;
		}
	}

	function resetDialog() {
		fileError = '';
		submitError = '';
		serverResult = null;
	}
</script>

<Button
	type="button"
	{variant}
	class="h-11"
	onclick={() => {
		resetDialog();
		open = true;
	}}
>
	<Upload class="size-4" /> Impor CSV
</Button>

<Dialog.Root bind:open>
	<Dialog.Content class="md:max-w-3xl">
		<Dialog.Header class="px-5 pt-5 pr-14">
			<Dialog.Title>
				{mode === 'products' ? 'Impor CSV produk & stok awal' : 'Impor CSV pemasok'}
			</Dialog.Title>
			<Dialog.Description>
				Unggah atau tempel CSV (maks 2 MB, {MAX_IMPORT_ROWS} baris), petakan kolom, lalu pratinjau sebelum
				menyimpan.
			</Dialog.Description>
		</Dialog.Header>

		<div class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pb-3 text-sm">
			<div
				class="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 p-3"
			>
				<div class="flex items-center gap-2 text-xs text-muted-foreground">
					<FileSpreadsheet class="size-4 shrink-0 text-foreground" />
					<span>Butuh format kolom yang rapi? Unduh contoh template CSV.</span>
				</div>
				<Button
					type="button"
					size="sm"
					variant="outline"
					class="h-9"
					onclick={() =>
						downloadTextFile(
							mode === 'products' ? 'contoh-impor-produk.csv' : 'contoh-impor-pemasok.csv',
							mode === 'products' ? PRODUCT_CSV_TEMPLATE : SUPPLIER_CSV_TEMPLATE
						)}
				>
					<Download class="size-3.5" /> Unduh contoh CSV
				</Button>
			</div>

			<div class="grid gap-3 md:grid-cols-2">
				<Field label="Unggah berkas CSV/TSV" id={`csv-file-${mode}`}>
					<input
						id={`csv-file-${mode}`}
						type="file"
						accept=".csv,.tsv,.txt,text/csv"
						class="block w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm file:mr-3 file:border-0 file:bg-transparent file:text-xs file:font-medium"
						onchange={onFileSelected}
					/>
					{#if fileName}
						<span class="text-xs text-muted-foreground">Berkas: {fileName}</span>
					{/if}
				</Field>
				<Field label="Jika SKU / nama sudah terdaftar" id={`csv-dup-${mode}`}>
					<Select id={`csv-dup-${mode}`} name="duplicateMode" bind:value={duplicateMode}>
						<option value="skip">Lewati baris duplikat</option>
						<option value="update">Perbarui data yang sudah ada (perlu persetujuan)</option>
					</Select>
				</Field>
			</div>

			<Field label="Atau tempel isi CSV di sini" id={`csv-paste-${mode}`}>
				<Textarea
					id={`csv-paste-${mode}`}
					rows={4}
					value={csvText}
					placeholder={mode === 'products'
						? 'SKU,Nama Produk,Satuan,Harga Jual,Stok Awal\nKPH-M,Kaos Polos Hitam M,pcs,65000,24'
						: 'Nama Pemasok,Nomor WhatsApp,Email,Instagram\nPT Sumber Kopi,081234567890,order@sumber.id,sumberkopi'}
					oninput={(e: Event & { currentTarget: HTMLTextAreaElement }) =>
						applyCsvContent(fileName || 'tempel.csv', e.currentTarget.value)}
				/>
			</Field>

			{#if fileError}
				<p
					class="rounded-lg border border-destructive/40 px-3 py-2 text-xs text-destructive"
					role="alert"
				>
					{fileError}
				</p>
			{/if}
			{#if tooManyRows}
				<p
					class="rounded-lg border border-destructive/40 px-3 py-2 text-xs text-destructive"
					role="alert"
				>
					Jumlah baris ({parsedTable.rows.length}) melebihi batas {MAX_IMPORT_ROWS} baris per impor.
				</p>
			{/if}

			{#if parsedTable.headers.length > 0 && !tooManyRows}
				<div class="flex flex-col gap-2 rounded-xl border p-3">
					<span class="text-xs font-medium text-muted-foreground">Pemetaan kolom</span>
					{#if mode === 'products'}
						<div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
							{#each [['name', 'Nama produk *'], ['sku', 'SKU'], ['unit', 'Satuan'], ['sellPriceIdr', 'Harga jual'], ['initialStock', 'Stok awal'], ['minStock', 'Stok min'], ['reorderQty', 'Pesan ulang'], ['locationName', 'Lokasi'], ['batch', 'Batch'], ['expiresOn', 'Kedaluwarsa']] as [fieldKey, fieldLabel] (fieldKey)}
								<label class="flex flex-col gap-1 text-xs">
									<span class="text-muted-foreground">{fieldLabel}</span>
									<Select bind:value={productMap[fieldKey as keyof ProductColumnMapping]}>
										<option value="">-- Abaikan --</option>
										{#each parsedTable.headers as h (h)}
											<option value={h}>{h}</option>
										{/each}
									</Select>
								</label>
							{/each}
						</div>
					{:else}
						<div class="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
							{#each [['name', 'Nama pemasok *'], ['phone', 'Nomor WhatsApp'], ['email', 'Email'], ['instagram', 'Instagram'], ['facebook', 'Facebook'], ['threads', 'Threads'], ['tiktok', 'TikTok'], ['address', 'Alamat'], ['leadTimeDays', 'Lama kirim (hari)'], ['notes', 'Catatan']] as [fieldKey, fieldLabel] (fieldKey)}
								<label class="flex flex-col gap-1 text-xs">
									<span class="text-muted-foreground">{fieldLabel}</span>
									<Select bind:value={supplierMap[fieldKey as keyof SupplierColumnMapping]}>
										<option value="">-- Abaikan --</option>
										{#each parsedTable.headers as h (h)}
											<option value={h}>{h}</option>
										{/each}
									</Select>
								</label>
							{/each}
						</div>
					{/if}
				</div>

				<div class="flex flex-col gap-2">
					<div class="flex flex-wrap items-center justify-between gap-2 text-xs">
						<span class="font-medium">
							Pratinjau ({previewRows.length} baris: {readyRows.length} siap diproses, {skippedDuplicateCount}
							duplikat dilewati, {invalidRows.length} galat)
						</span>
						{#if invalidRows.length > 0 && !serverResult}
							<Button
								type="button"
								size="sm"
								variant="outline"
								class="h-8 text-xs"
								onclick={() =>
									downloadTextFile(
										'galat-pratinjau-impor.csv',
										buildErrorCsv(
											invalidRows.map((r) => ({
												rowNo: r.rowNo,
												label: r.label,
												status: r.status,
												reason: r.error
											}))
										)
									)}
							>
								<Download class="size-3.5" /> Unduh galat pratinjau
							</Button>
						{/if}
					</div>

					<div class="max-h-48 overflow-auto rounded-lg border">
						<table class="w-full text-left text-xs">
							<thead class="bg-muted/60 text-muted-foreground">
								<tr>
									<th class="px-2.5 py-1.5">Baris</th>
									<th class="px-2.5 py-1.5">Nama</th>
									<th class="px-2.5 py-1.5">Status</th>
									<th class="px-2.5 py-1.5">Keterangan</th>
								</tr>
							</thead>
							<tbody class="divide-y">
								{#each previewRows.slice(0, 8) as row (row.rowNo)}
									<tr>
										<td class="px-2.5 py-1.5 tabular-nums">{row.rowNo}</td>
										<td class="px-2.5 py-1.5 font-medium">{row.label}</td>
										<td class="px-2.5 py-1.5">
											{#if row.status === 'siap'}
												<span
													class="rounded-full bg-green-100 px-2 py-0.5 text-[11px] text-green-800 dark:bg-green-950 dark:text-green-200"
												>
													Siap
												</span>
											{:else if row.status === 'duplikat'}
												<span
													class="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] text-amber-800 dark:bg-amber-950 dark:text-amber-200"
												>
													{duplicateMode === 'update' ? 'Perbarui' : 'Duplikat'}
												</span>
											{:else}
												<span
													class="rounded-full bg-red-100 px-2 py-0.5 text-[11px] text-red-800 dark:bg-red-950 dark:text-red-200"
												>
													Galat
												</span>
											{/if}
										</td>
										<td class="px-2.5 py-1.5 text-muted-foreground">{row.error ?? 'Valid'}</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				</div>
			{/if}

			{#if submitError}
				<p
					class="rounded-lg border border-destructive/40 px-3 py-2 text-xs text-destructive"
					role="alert"
				>
					{submitError}
				</p>
			{/if}

			{#if serverResult}
				<div class="flex flex-col gap-2 rounded-xl border bg-muted/40 p-3 text-xs" role="status">
					<p class="font-medium text-foreground">{serverResult.done}</p>
					{#if serverResult.summary}
						<p class="text-muted-foreground">
							Diimpor: {serverResult.summary.imported} · Diperbarui: {serverResult.summary.updated} ·
							Dilewati: {serverResult.summary.skipped} · Galat:
							{serverResult.summary.failed + invalidRows.length}
						</p>
					{/if}
					{#if serverResult.errorReportRows.length > 0}
						<div>
							<Button
								type="button"
								size="sm"
								variant="outline"
								class="h-9"
								onclick={() =>
									downloadTextFile(
										`laporan-galat-${mode}.csv`,
										buildErrorCsv(serverResult?.errorReportRows ?? [])
									)}
							>
								<Download class="size-3.5" /> Unduh CSV galat ({serverResult.errorReportRows
									.length})
							</Button>
						</div>
					{/if}
				</div>
			{/if}
		</div>
		<form
			class="flex flex-col-reverse gap-2 border-t bg-popover px-5 py-3 sm:flex-row sm:justify-end"
			onsubmit={submitImport}
		>
			<Button
				type="button"
				variant="outline"
				class="h-11"
				disabled={submitting}
				onclick={() => {
					open = false;
				}}
			>
				Tutup
			</Button>
			<Button
				type="submit"
				class="h-11"
				disabled={submitting || readyRows.length === 0 || tooManyRows}
			>
				{submitting ? 'Mengimpor…' : `Impor sekarang (${readyRows.length})`}
			</Button>
		</form>
	</Dialog.Content>
</Dialog.Root>
