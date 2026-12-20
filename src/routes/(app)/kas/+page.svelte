<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import Archive from '@lucide/svelte/icons/archive';
	import ArrowDownLeft from '@lucide/svelte/icons/arrow-down-left';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import Banknote from '@lucide/svelte/icons/banknote';
	import Check from '@lucide/svelte/icons/check';
	import Link2 from '@lucide/svelte/icons/link-2';
	import Plus from '@lucide/svelte/icons/plus';
	import Search from '@lucide/svelte/icons/search';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import {
		cashAccountTypeLabels,
		cashAccountTypes,
		cashInKinds,
		cashOutKinds,
		cashTransactionKindLabels,
		cashTransactionStatusClasses,
		cashTransactionStatusLabels
	} from '#lib/cash/ledger.js';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { formatRupiah } from '#lib/format.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let search = $state('');
	let accountFilter = $state('');
	let tabFilter = $state<'semua' | 'belum'>('semua');

	$effect(() => {
		search = data.query;
		accountFilter = data.accountId;
		tabFilter = data.tab;
	});

	const shortDate = (value: string) =>
		new Intl.DateTimeFormat('id-ID', {
			day: 'numeric',
			month: 'short',
			year: 'numeric',
			timeZone: 'UTC'
		}).format(new Date(`${value}T00:00:00Z`));

	const inCategories = $derived(data.categories.filter((c) => c.kind === 'masuk'));
	const outCategories = $derived(data.categories.filter((c) => c.kind === 'keluar'));
	const defaultAccountId = $derived(data.accountId || data.accounts[0]?.id || '');

	function applyFilters(next: { rekening?: string; tab?: 'semua' | 'belum'; q?: string } = {}) {
		const rekening = next.rekening ?? accountFilter;
		const tab = next.tab ?? tabFilter;
		const q = (next.q ?? search).trim();
		const params = new SvelteURLSearchParams();
		if (rekening) params.set('rekening', rekening);
		if (tab === 'belum') params.set('tab', 'belum');
		if (q) params.set('q', q);
		const qs = params.toString();
		return goto(qs ? resolve(`/(app)/kas?${qs}`) : resolve('/(app)/kas'));
	}

	function onSearchSubmit(event: SubmitEvent) {
		event.preventDefault();
		void applyFilters();
	}

	type Trx = PageProps['data']['transactions'][number];
	const candidatesFor = (trx: Trx) =>
		data.postedForMatch.filter(
			(c) =>
				c.id !== trx.id &&
				c.accountId === trx.accountId &&
				c.direction === trx.direction &&
				c.amountIdr === trx.amountIdr
		);
</script>

<ModulePage
	title="Kas & bank"
	description="Rekening kas dan bank, uang masuk, uang keluar, dan pencocokan manual."
	emptyTitle="Belum ada rekening kas"
	emptyDescription="Tambahkan rekening kas atau bank pertamamu untuk mulai mencatat uang masuk dan keluar."
	icon={Banknote}
	hasData={data.accounts.length > 0}
>
	{#snippet actions()}
		{@render addAccount()}
		{#if data.accounts.length > 0}
			{@render recordOut()}
			{@render recordIn()}
		{/if}
	{/snippet}
	{#snippet emptyAction()}
		{@render addAccount()}
	{/snippet}

	<SavedNotice done={form?.done} />

	<section aria-label="Daftar rekening" class="flex gap-3 overflow-x-auto pb-1">
		{#each data.accounts as acc (acc.id)}
			{@const selected = data.accountId === acc.id}
			<div
				class="flex min-w-[220px] shrink-0 flex-col justify-between gap-2 rounded-xl border p-4 transition-colors {selected
					? 'border-primary bg-accent/40'
					: 'bg-card'}"
			>
				<button
					type="button"
					class="flex min-h-11 flex-col items-start gap-1 text-left"
					onclick={() => void applyFilters({ rekening: selected ? '' : acc.id })}
				>
					<span class="text-sm font-medium">
						{acc.name}
						{#if acc.accountNumberLast4}
							<span class="text-muted-foreground">· {acc.accountNumberLast4}</span>
						{/if}
					</span>
					<span class="text-xs text-muted-foreground">
						{cashAccountTypeLabels[acc.accountType]}
					</span>
					<span
						class="mt-1 text-lg font-semibold tabular-nums {acc.balanceIdr < 0
							? 'text-red-600 dark:text-red-400'
							: ''}"
					>
						{formatRupiah(acc.balanceIdr)}
					</span>
				</button>
				<div class="flex items-center justify-between gap-2">
					{#if acc.uncategorizedCount > 0}
						<span
							class="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200"
						>
							{acc.uncategorizedCount} draf
						</span>
					{:else}
						<span class="text-xs text-muted-foreground">Terbarui</span>
					{/if}
					<ActionSheet
						label="Arsipkan"
						icon={Archive}
						variant="ghost"
						size="sm"
						title="Arsipkan rekening"
						description="Rekening {acc.name} tidak akan muncul di pilihan baru."
						action="?/archiveAccount"
						submitLabel="Arsipkan"
					>
						{#snippet fields()}
							<input type="hidden" name="accountId" value={acc.id} />
							<p class="text-sm text-muted-foreground">
								Histori transaksi lama dan saldo buku tetap tersimpan aman di Audit.
							</p>
						{/snippet}
					</ActionSheet>
				</div>
			</div>
		{/each}
	</section>

	<form method="GET" class="flex flex-col gap-3" role="search" onsubmit={onSearchSubmit}>
		<div class="flex flex-wrap gap-2" role="group" aria-label="Tab transaksi">
			<Button
				type="button"
				variant={tabFilter === 'semua' ? 'default' : 'outline'}
				class="h-11"
				aria-pressed={tabFilter === 'semua'}
				onclick={() => void applyFilters({ tab: 'semua' })}
			>
				Semua transaksi
			</Button>
			<Button
				type="button"
				variant={tabFilter === 'belum' ? 'default' : 'outline'}
				class="h-11"
				aria-pressed={tabFilter === 'belum'}
				onclick={() => void applyFilters({ tab: 'belum' })}
			>
				Belum dikategorikan ({data.uncategorizedCount})
			</Button>
		</div>

		<div class="flex flex-col gap-2 md:flex-row">
			<Select
				id="kas-filter-rekening"
				name="rekening"
				class="h-11 text-base md:w-56 md:text-sm"
				aria-label="Saring rekening"
				bind:value={accountFilter}
				onchange={() => void applyFilters({ rekening: accountFilter })}
			>
				<option value="">Semua rekening</option>
				{#each data.accounts as acc (acc.id)}
					<option value={acc.id}>{acc.name}</option>
				{/each}
			</Select>
			<div class="flex flex-1 gap-2">
				<Input
					name="q"
					type="search"
					maxlength={80}
					class="h-11 text-base md:text-sm"
					placeholder="Cari nomor KAS, keterangan, atau referensi..."
					aria-label="Cari transaksi"
					bind:value={search}
				/>
				<Button type="submit" variant="outline" class="h-11 shrink-0">
					<Search class="size-4" />
					Cari
				</Button>
			</div>
		</div>
	</form>

	{#if data.transactions.length === 0}
		<div
			class="flex flex-col items-center gap-3 rounded-xl border border-dashed bg-card px-6 py-12 text-center"
		>
			<p class="text-sm font-medium">
				{data.tab === 'belum'
					? 'Tidak ada transaksi yang menunggu dikategorikan.'
					: 'Belum ada transaksi pada saringan ini.'}
			</p>
			<div class="flex flex-wrap justify-center gap-2">
				{@render recordIn()}
				{@render recordOut()}
			</div>
		</div>
	{:else}
		<p class="text-xs text-muted-foreground">
			Menampilkan {data.transactions.length} transaksi terbaru{data.totalCount > data.limit
				? ` dari ${data.totalCount}`
				: ''}.
		</p>

		<div class="hidden overflow-x-auto rounded-xl border bg-card md:block">
			<table class="w-full text-left text-sm">
				<thead class="border-b bg-muted/40 text-xs text-muted-foreground">
					<tr>
						<th class="px-4 py-3 font-medium">Tanggal</th>
						<th class="px-4 py-3 font-medium">No. & Jenis</th>
						<th class="px-4 py-3 font-medium">Kategori & Keterangan</th>
						<th class="px-4 py-3 font-medium">Status</th>
						<th class="px-4 py-3 text-right font-medium">Masuk</th>
						<th class="px-4 py-3 text-right font-medium">Keluar</th>
						<th class="px-4 py-3 text-right font-medium">Saldo berjalan</th>
						<th class="px-4 py-3 text-right font-medium">Aksi</th>
					</tr>
				</thead>
				<tbody class="divide-y">
					{#each data.transactions as trx (trx.id)}
						<tr>
							<td class="px-4 py-3 whitespace-nowrap">
								<div>{shortDate(trx.trxDate)}</div>
								<div class="text-xs text-muted-foreground">{trx.accountName}</div>
							</td>
							<td class="px-4 py-3 whitespace-nowrap">
								<div class="font-medium">{trx.number}</div>
								<div class="text-xs text-muted-foreground">
									{cashTransactionKindLabels[trx.trxKind]}
								</div>
							</td>
							<td class="px-4 py-3">
								<div class="font-medium">{trx.description}</div>
								<div class="text-xs text-muted-foreground">
									{trx.categoryName ?? 'Tanpa kategori'}{trx.externalRef
										? ` · Ref ${trx.externalRef}`
										: ''}
								</div>
							</td>
							<td class="px-4 py-3">
								<span
									class="inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium {cashTransactionStatusClasses[
										trx.status
									]}"
								>
									{cashTransactionStatusLabels[trx.status]}
								</span>
							</td>
							<td class="px-4 py-3 text-right whitespace-nowrap tabular-nums">
								{trx.direction === 'masuk' ? formatRupiah(trx.amountIdr) : '—'}
							</td>
							<td class="px-4 py-3 text-right whitespace-nowrap tabular-nums">
								{trx.direction === 'keluar' ? formatRupiah(trx.amountIdr) : '—'}
							</td>
							<td
								class="px-4 py-3 text-right font-medium whitespace-nowrap tabular-nums {trx.runningBalanceIdr !==
									null && trx.runningBalanceIdr < 0
									? 'text-red-600 dark:text-red-400'
									: ''}"
							>
								{trx.runningBalanceIdr !== null ? formatRupiah(trx.runningBalanceIdr) : '—'}
							</td>
							<td class="px-4 py-3">
								<div class="flex justify-end gap-1">
									{#if trx.status === 'draf'}
										{@render categorizeSheet(trx)}
										{@render matchSheet(trx)}
									{/if}
									{#if trx.status === 'draf' || trx.status === 'terbit'}
										{@render voidSheet(trx)}
									{/if}
								</div>
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>

		<ul class="flex flex-col gap-3 md:hidden">
			{#each data.transactions as trx (trx.id)}
				<li class="flex flex-col gap-2 rounded-xl border bg-card p-4">
					<div class="flex items-start justify-between gap-2">
						<div class="min-w-0">
							<p class="font-medium">{trx.description}</p>
							<p class="text-xs text-muted-foreground">
								{trx.accountName} · {shortDate(trx.trxDate)}
								{trx.categoryName ? `· ${trx.categoryName}` : ''}
							</p>
						</div>
						<span
							class="inline-flex shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium {cashTransactionStatusClasses[
								trx.status
							]}"
						>
							{cashTransactionStatusLabels[trx.status]}
						</span>
					</div>
					<div class="flex items-center justify-between gap-2 text-sm">
						<span class="text-xs text-muted-foreground">{trx.number}</span>
						<span class="font-semibold tabular-nums">
							{trx.direction === 'masuk' ? '+' : '–'}
							{formatRupiah(trx.amountIdr)}
						</span>
					</div>
					{#if trx.status === 'draf' || trx.status === 'terbit'}
						<div class="flex flex-wrap gap-2 pt-1">
							{#if trx.status === 'draf'}
								{@render categorizeSheet(trx)}
								{@render matchSheet(trx)}
							{/if}
							{#if trx.status === 'draf' || trx.status === 'terbit'}
								{@render voidSheet(trx)}
							{/if}
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</ModulePage>

{#snippet addAccount()}
	<ActionSheet
		label="Tambah rekening"
		icon={Plus}
		variant={data.accounts.length > 0 ? 'outline' : 'default'}
		title="Tambah rekening"
		description="Buat rekening kas, bank, atau catatan saldo marketplace."
		action="?/createAccount"
		submitLabel="Simpan rekening"
	>
		{#snippet fields()}
			<Field label="Nama rekening" id="acc-name">
				<Input
					id="acc-name"
					name="name"
					maxlength={80}
					required
					class="text-base md:text-sm"
					placeholder="Mis. BCA Utama atau Kas toko"
				/>
			</Field>
			<Field label="Jenis rekening" id="acc-type">
				<Select id="acc-type" name="accountType" class="text-base md:text-sm" required>
					{#each cashAccountTypes as kind (kind)}
						<option value={kind}>{cashAccountTypeLabels[kind]}</option>
					{/each}
				</Select>
			</Field>
			<Field label="4 digit terakhir rekening (opsional)" id="acc-last4">
				<Input
					id="acc-last4"
					name="accountNumberLast4"
					maxlength={8}
					class="text-base md:text-sm"
					placeholder="1234"
				/>
			</Field>
			<Field label="Saldo awal (Rp)" id="acc-open">
				<Input
					id="acc-open"
					name="openingBalanceIdr"
					inputmode="numeric"
					value="0"
					class="text-base md:text-sm"
				/>
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet recordIn()}
	<ActionSheet
		label="Uang masuk"
		icon={ArrowDownLeft}
		title="Uang masuk"
		description="Catat pemasukan ke rekening."
		action="?/recordIn"
		submitLabel="Simpan & terbitkan"
	>
		{#snippet fields()}
			<Field label="Rekening" id="in-acc">
				<Select
					id="in-acc"
					name="accountId"
					value={defaultAccountId}
					class="text-base md:text-sm"
					required
				>
					{#each data.accounts as acc (acc.id)}
						<option value={acc.id}>{acc.name}</option>
					{/each}
				</Select>
			</Field>
			<Field label="Jenis transaksi" id="in-kind">
				<Select id="in-kind" name="trxKind" class="text-base md:text-sm" required>
					{#each cashInKinds as kind (kind)}
						<option value={kind}>{cashTransactionKindLabels[kind]}</option>
					{/each}
				</Select>
			</Field>
			<Field label="Tanggal" id="in-date">
				<Input
					id="in-date"
					name="trxDate"
					type="date"
					value={data.today}
					class="text-base md:text-sm"
					required
				/>
			</Field>
			<Field label="Jumlah (Rp)" id="in-amt">
				<Input
					id="in-amt"
					name="amountIdr"
					inputmode="numeric"
					required
					class="text-base md:text-sm"
					placeholder="350000"
				/>
			</Field>
			<Field label="Kategori (opsional)" id="in-cat">
				<Select id="in-cat" name="categoryId" class="text-base md:text-sm">
					<option value="">Tanpa kategori</option>
					{#each inCategories as cat (cat.id)}
						<option value={cat.id}>{cat.name}</option>
					{/each}
				</Select>
			</Field>
			<Field label="Tautkan ke pesanan (opsional)" id="in-so">
				<Select id="in-so" name="salesOrderId" class="text-base md:text-sm">
					<option value="">Tidak ditautkan</option>
					{#each data.salesOrders as so (so.id)}
						<option value={so.id}>{so.number} · {so.buyerName}</option>
					{/each}
				</Select>
			</Field>
			<Field label="No. referensi (opsional)" id="in-ref">
				<Input id="in-ref" name="externalRef" maxlength={120} class="text-base md:text-sm" />
			</Field>
			<Field label="Keterangan" id="in-desc">
				<Textarea
					id="in-desc"
					name="description"
					maxlength={300}
					rows={2}
					required
					class="text-base md:text-sm"
				/>
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet recordOut()}
	<ActionSheet
		label="Uang keluar"
		icon={ArrowUpRight}
		variant="outline"
		title="Uang keluar"
		description="Catat pengeluaran dari rekening."
		action="?/recordOut"
		submitLabel="Simpan & terbitkan"
	>
		{#snippet fields()}
			<Field label="Rekening" id="out-acc">
				<Select
					id="out-acc"
					name="accountId"
					value={defaultAccountId}
					class="text-base md:text-sm"
					required
				>
					{#each data.accounts as acc (acc.id)}
						<option value={acc.id}>{acc.name}</option>
					{/each}
				</Select>
			</Field>
			<Field label="Jenis transaksi" id="out-kind">
				<Select id="out-kind" name="trxKind" class="text-base md:text-sm" required>
					{#each cashOutKinds as kind (kind)}
						<option value={kind}>{cashTransactionKindLabels[kind]}</option>
					{/each}
				</Select>
			</Field>
			<Field label="Tanggal" id="out-date">
				<Input
					id="out-date"
					name="trxDate"
					type="date"
					value={data.today}
					class="text-base md:text-sm"
					required
				/>
			</Field>
			<Field label="Jumlah (Rp)" id="out-amt">
				<Input
					id="out-amt"
					name="amountIdr"
					inputmode="numeric"
					required
					class="text-base md:text-sm"
					placeholder="150000"
				/>
			</Field>
			<Field label="Kategori (opsional)" id="out-cat">
				<Select id="out-cat" name="categoryId" class="text-base md:text-sm">
					<option value="">Tanpa kategori</option>
					{#each outCategories as cat (cat.id)}
						<option value={cat.id}>{cat.name}</option>
					{/each}
				</Select>
			</Field>
			<Field label="Tautkan ke PO pemasok (opsional)" id="out-po">
				<Select id="out-po" name="purchaseOrderId" class="text-base md:text-sm">
					<option value="">Tidak ditautkan</option>
					{#each data.purchaseOrders as po (po.id)}
						<option value={po.id}>{po.number}</option>
					{/each}
				</Select>
			</Field>
			<Field label="No. referensi (opsional)" id="out-ref">
				<Input id="out-ref" name="externalRef" maxlength={120} class="text-base md:text-sm" />
			</Field>
			<Field label="Keterangan" id="out-desc">
				<Textarea
					id="out-desc"
					name="description"
					maxlength={300}
					rows={2}
					required
					class="text-base md:text-sm"
				/>
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet categorizeSheet(trx: Trx)}
	{@const matchingCats = trx.direction === 'masuk' ? inCategories : outCategories}
	<ActionSheet
		label="Kategorikan"
		icon={Check}
		variant="outline"
		size="sm"
		title="Kategorikan {trx.number}"
		description="Pilih kategori untuk menerbitkan transaksi {formatRupiah(trx.amountIdr)} ke saldo."
		action="?/categorize"
		submitLabel="Terbitkan transaksi"
	>
		{#snippet fields()}
			<input type="hidden" name="transactionId" value={trx.id} />
			{#if matchingCats.length === 0}
				<p class="text-sm text-muted-foreground">
					Belum ada kategori {trx.direction === 'masuk' ? 'Uang masuk' : 'Uang keluar'}. Tambahkan
					di tab <a href={resolve('/(app)/kas/kategori')} class="underline">Kategori</a> terlebih dahulu.
				</p>
			{:else}
				<Field label="Kategori" id="cat-{trx.id}">
					<Select id="cat-{trx.id}" name="categoryId" class="text-base md:text-sm" required>
						{#each matchingCats as cat (cat.id)}
							<option value={cat.id}>{cat.name}</option>
						{/each}
					</Select>
				</Field>
			{/if}
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet matchSheet(trx: Trx)}
	{@const candidates = candidatesFor(trx)}
	<ActionSheet
		label="Cocokkan"
		icon={Link2}
		variant="outline"
		size="sm"
		title="Cocokkan {trx.number}"
		description="Tautkan draf {formatRupiah(
			trx.amountIdr
		)} ke transaksi Terbit yang sama agar tidak terhitung ganda."
		action="?/match"
		submitLabel="Tandai cocok"
	>
		{#snippet fields()}
			<input type="hidden" name="draftTransactionId" value={trx.id} />
			{#if candidates.length === 0}
				<p class="text-sm text-muted-foreground">
					Belum ada transaksi Terbit di rekening dan arah yang sama dengan nominal {formatRupiah(
						trx.amountIdr
					)}.
				</p>
			{:else}
				<Field label="Pilih transaksi Terbit" id="match-{trx.id}">
					<Select
						id="match-{trx.id}"
						name="targetTransactionId"
						class="text-base md:text-sm"
						required
					>
						{#each candidates as c (c.id)}
							<option value={c.id}>{c.number} · {shortDate(c.trxDate)} · {c.description}</option>
						{/each}
					</Select>
				</Field>
			{/if}
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet voidSheet(trx: Trx)}
	<ActionSheet
		label="Batalkan"
		icon={Trash2}
		variant="ghost"
		size="sm"
		title="Batalkan {trx.number}"
		description="Transaksi akan ditandai Dibatalkan dan dikeluarkan dari saldo rekening."
		action="?/void"
		submitLabel="Batalkan transaksi"
	>
		{#snippet fields()}
			<input type="hidden" name="transactionId" value={trx.id} />
			<p class="text-sm text-muted-foreground">
				{trx.description} ({formatRupiah(trx.amountIdr)}). Transaksi tidak dihapus permanen dan
				tetap tercatat di Audit.
			</p>
		{/snippet}
	</ActionSheet>
{/snippet}
