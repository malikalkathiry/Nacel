<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import Plus from '@lucide/svelte/icons/plus';
	import Search from '@lucide/svelte/icons/search';
	import ShoppingCart from '@lucide/svelte/icons/shopping-cart';
	import Upload from '@lucide/svelte/icons/upload';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { dateLabel, formatRupiah } from '#lib/format.js';
	import {
		salesChannelLabels,
		salesChannels,
		salesOrderStatusClasses,
		salesOrderStatusLabels,
		salesOrderStatuses
	} from '#lib/sales/orders.js';
	import HoverGlide from '#lib/components/HoverGlide.svelte';
	import { HoverHighlight } from '#lib/hover-highlight.svelte.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const rowGlide = new HoverHighlight();

	let search = $state('');
	let channelFilter = $state('semua');
	let statusFilter = $state('semua');

	$effect(() => {
		search = data.query;
		channelFilter = data.channel;
		statusFilter = data.status;
	});

	const formatQty = (value: string | number) =>
		new Intl.NumberFormat('id-ID', { maximumFractionDigits: 3 }).format(Number(value));

	const hasActiveFilters = $derived(
		data.query !== '' || data.channel !== 'semua' || data.status !== 'semua'
	);

	function applyFilters(next: { q?: string; kanal?: string; status?: string } = {}) {
		const q = (next.q ?? search).trim();
		const kanal = next.kanal ?? channelFilter;
		const status = next.status ?? statusFilter;
		const params = new SvelteURLSearchParams();
		if (q) params.set('q', q);
		if (kanal && kanal !== 'semua') params.set('kanal', kanal);
		if (status && status !== 'semua') params.set('status', status);
		const qs = params.toString();
		return goto(qs ? resolve(`/(app)/penjualan?${qs}`) : resolve('/(app)/penjualan'), {
			reset: false
		});
	}

	function onSearchSubmit(event: SubmitEvent) {
		event.preventDefault();
		void applyFilters();
	}
</script>

<ModulePage
	done={page.state.dibuat ? 'pesanan baru' : undefined}
	title="Penjualan & pesanan"
	description="Kelola pesanan lintas kanal dan kirim barang."
	emptyTitle="Belum ada pesanan"
	emptyDescription="Catat pesanan dari WhatsApp, toko, atau marketplace untuk mulai melacak pengiriman dan stok."
	icon={ShoppingCart}
	hasData={true}
>
	{#snippet actions()}
		{@render create()}
	{/snippet}
	{#snippet emptyAction()}
		{@render create()}
	{/snippet}

	<p class="rounded-lg border border-dashed px-4 py-3 text-xs text-muted-foreground">
		{#if data.marketplace.shops.length === 0}
			Pesanan marketplace masuk lewat impor CSV Seller Center. API resmi Shopee dan TikTok Shop
			belum tersambung (butuh pendaftaran partner).
		{:else}
			{data.marketplace.shops.length} toko marketplace dipetakan, semuanya
			{data.marketplace.shops.every((shop) => shop.mode === 'simulasi')
				? 'dalam mode simulasi (belum tersambung)'
				: 'sesuai status di Koneksi'}. Antrean sinkron keluar: {data.marketplace.shops.reduce(
				(sum, shop) => sum + (shop.jobs.menunggu ?? 0),
				0
			)} menunggu, {data.marketplace.shops.reduce((sum, shop) => sum + (shop.jobs.gagal ?? 0), 0)} gagal.
			Kejadian butuh pemetaan: {data.marketplace.shops.reduce(
				(sum, shop) => sum + (shop.events.butuh_pemetaan ?? 0),
				0
			)}.
		{/if}
		<a href={resolve('/(app)/koneksi')} class="underline underline-offset-4">Buka Koneksi</a>
	</p>

	<form method="GET" class="flex flex-col gap-3" role="search" onsubmit={onSearchSubmit}>
		<input type="hidden" name="status" value={statusFilter} />
		<div class="flex flex-col gap-2 md:flex-row">
			<div class="flex flex-1 gap-2">
				<Input
					name="q"
					type="search"
					maxlength={80}
					class="h-11 text-base md:text-sm"
					placeholder="Cari nomor pesanan, pembeli, atau ref. kanal..."
					aria-label="Cari pesanan"
					bind:value={search}
				/>
				<Button type="submit" variant="outline" class="h-11 shrink-0">
					<Search class="size-4" />
					Cari
				</Button>
			</div>
			<div class="grid grid-cols-2 gap-2 md:block">
				<Select
					id="filter-kanal"
					name="kanal"
					class="h-11 text-base md:w-48 md:text-sm"
					aria-label="Saring kanal"
					bind:value={channelFilter}
					onchange={() => void applyFilters({ kanal: channelFilter })}
				>
					<option value="semua">Semua kanal</option>
					{#each salesChannels as channel (channel)}
						<option value={channel}>{salesChannelLabels[channel]}</option>
					{/each}
				</Select>
				<Select
					id="filter-status-mobile"
					class="h-11 text-base md:hidden"
					aria-label="Saring status pesanan"
					bind:value={statusFilter}
					onchange={() => void applyFilters({ status: statusFilter })}
				>
					<option value="semua">Semua status</option>
					{#each salesOrderStatuses as status (status)}
						<option value={status}>{salesOrderStatusLabels[status]}</option>
					{/each}
				</Select>
			</div>
		</div>

		<div class="hidden flex-wrap gap-2 md:flex" role="group" aria-label="Saring status pesanan">
			<Button
				type="button"
				class="h-11"
				size="sm"
				variant={statusFilter === 'semua' ? 'default' : 'outline'}
				aria-pressed={statusFilter === 'semua'}
				onclick={() => {
					statusFilter = 'semua';
					void applyFilters({ status: 'semua' });
				}}
			>
				Semua
			</Button>
			{#each salesOrderStatuses as status (status)}
				<Button
					type="button"
					class="h-11"
					size="sm"
					variant={statusFilter === status ? 'default' : 'outline'}
					aria-pressed={statusFilter === status}
					onclick={() => {
						statusFilter = status;
						void applyFilters({ status });
					}}
				>
					{salesOrderStatusLabels[status]}
				</Button>
			{/each}
		</div>
	</form>

	{#if data.orders.length > 0}
		<p class="text-xs text-muted-foreground">
			{data.totalCount > data.orders.length
				? `Menampilkan ${data.orders.length} pesanan terbaru dari ${data.totalCount} pesanan.`
				: `Menampilkan ${data.orders.length} pesanan terbaru.`}
		</p>
	{/if}

	<div class="relative hidden overflow-x-auto rounded-xl border bg-card md:block">
		<HoverGlide highlight={rowGlide} class="bg-row-hover" />
		<table class="relative w-full text-left text-sm">
			<thead class="border-b bg-muted/40 text-xs text-muted-foreground">
				<tr>
					<th class="px-4 py-3 font-medium">Referensi</th>
					<th class="px-4 py-3 font-medium">Pelanggan</th>
					<th class="px-4 py-3 font-medium">Kanal</th>
					<th class="px-4 py-3 font-medium">Ref. kanal</th>
					<th class="px-4 py-3 font-medium">Progres item</th>
					<th class="px-4 py-3 font-medium">Status</th>
					<th class="px-4 py-3 font-medium">Tanggal target</th>
					<th class="px-4 py-3 text-right font-medium">Total</th>
				</tr>
			</thead>
			<tbody class="divide-y" data-glide onmouseleave={rowGlide.hide} onfocusout={rowGlide.hide}>
				{#if data.orders.length === 0}
					<tr>
						<td colspan="8" class="px-4 py-10 text-center text-sm text-muted-foreground">
							{hasActiveFilters
								? 'Tidak ada pesanan pada saringan ini.'
								: 'Belum ada pesanan. Buat pesanan baru atau impor laporan untuk mengisi kolom di atas.'}
						</td>
					</tr>
				{:else}
					{#each data.orders as order (order.id)}
						<tr onmouseenter={rowGlide.move} onfocusin={rowGlide.move}>
							<td class="px-4 py-3 font-medium">
								<a
									href={resolve('/(app)/penjualan/[id]', { id: order.id })}
									class="inline-flex min-h-11 items-center underline-offset-4 hover:underline"
								>
									{order.number}
								</a>
							</td>
							<td class="px-4 py-3">
								<div class="flex flex-wrap items-center gap-1.5">
									<span>{order.buyerName}</span>
									{#if order.buyerCensored}
										<span
											class="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200"
										>
											Tersensor
										</span>
									{/if}
								</div>
							</td>
							<td class="px-4 py-3">{salesChannelLabels[order.channel]}</td>
							<td class="px-4 py-3 text-muted-foreground">{order.externalRef ?? '—'}</td>
							<td class="px-4 py-3 tabular-nums">
								{formatQty(order.totalShippedQty)}/{formatQty(order.totalQty)} unit
							</td>
							<td class="px-4 py-3">
								<span
									class="inline-block rounded-full px-2 py-0.5 text-xs font-medium {salesOrderStatusClasses[
										order.status
									]}"
								>
									{salesOrderStatusLabels[order.status]}
								</span>
							</td>
							<td class="px-4 py-3 text-muted-foreground">
								{order.targetOn ? dateLabel(order.targetOn) : '—'}
							</td>
							<td class="px-4 py-3 text-right font-medium tabular-nums">
								{formatRupiah(order.totalIdr)}
							</td>
						</tr>
					{/each}
				{/if}
			</tbody>
		</table>
	</div>

	{#if data.orders.length === 0}
		<p
			class="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground md:hidden"
		>
			{hasActiveFilters
				? 'Tidak ada pesanan pada saringan ini.'
				: 'Belum ada pesanan. Buat pesanan baru atau impor laporan untuk mulai mencatat.'}
		</p>
	{:else}
		<ul class="flex flex-col divide-y rounded-xl border bg-card md:hidden">
			{#each data.orders as order (order.id)}
				<li>
					<a
						href={resolve('/(app)/penjualan/[id]', { id: order.id })}
						class="flex min-h-11 flex-col gap-1.5 px-4 py-3 hover:bg-muted/50"
					>
						<div class="flex items-center justify-between gap-2">
							<span class="font-medium">{order.number}</span>
							<span
								class="rounded-full px-2 py-0.5 text-xs font-medium {salesOrderStatusClasses[
									order.status
								]}"
							>
								{salesOrderStatusLabels[order.status]}
							</span>
						</div>
						<div class="flex items-center justify-between gap-2">
							<span class="min-w-0 truncate text-xs text-muted-foreground">
								{order.buyerName}{order.buyerCensored ? ' · Tersensor' : ''}
							</span>
							<span class="shrink-0 text-sm font-medium tabular-nums">
								{formatRupiah(order.totalIdr)}
							</span>
						</div>
					</a>
				</li>
			{/each}
		</ul>
	{/if}
</ModulePage>

{#snippet create()}
	<div class="flex flex-wrap gap-2">
		<Button href={resolve('/(app)/penjualan/impor')} variant="outline" class="h-11">
			<Upload class="size-4" />
			Impor laporan
		</Button>
		<Button href={resolve('/(app)/penjualan/baru')} class="h-11">
			<Plus class="size-4" />
			Buat pesanan
		</Button>
	</div>
{/snippet}
