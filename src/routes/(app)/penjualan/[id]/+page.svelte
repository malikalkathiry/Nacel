<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import ChannelButtons from '#lib/components/contacts/ChannelButtons.svelte';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { dateLabel, formatDateTime, formatRupiah } from '#lib/format.js';
	import { locationPaths } from '#lib/locations.js';
	import {
		canTransitionSalesStatus,
		salesChannelLabels,
		salesOrderStatusClasses,
		salesOrderStatusLabels,
		settableSalesStatuses,
		type SalesChannel,
		type SalesOrderStatus
	} from '#lib/sales/orders.js';
	import { channelKindLabels, type ChannelKind } from '#lib/contact-channels.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const order = $derived(data.order);
	const status = $derived(order.status as SalesOrderStatus);
	const channel = $derived(order.channel as SalesChannel);
	const paths = $derived(locationPaths(data.locations));

	const formatQty = (value: string | number) =>
		new Intl.NumberFormat('id-ID', { maximumFractionDigits: 3 }).format(Number(value));
	const remainingToShip = (line: PageProps['data']['order']['lines'][number]) =>
		Math.max(0, Number(line.qty) - Number(line.shippedQty) - Number(line.canceledQty));
	const remainingToReturn = (line: PageProps['data']['order']['lines'][number]) =>
		Math.max(0, Number(line.shippedQty) - Number(line.returnedQty));

	const totalShipped = $derived(
		order.lines.reduce((sum, line) => sum + Math.round(Number(line.shippedQty) * 1000), 0)
	);
	const allShipped = $derived(
		order.lines.length > 0 &&
			order.lines.every(
				(line) =>
					Math.round((Number(line.shippedQty) + Number(line.canceledQty)) * 1000) >=
					Math.round(Number(line.qty) * 1000)
			)
	);
	const openShipLines = $derived(order.lines.filter((line) => remainingToShip(line) > 0));
	const openReturnLines = $derived(order.lines.filter((line) => remainingToReturn(line) > 0));
	const canShip = $derived(
		(status === 'menunggu' || status === 'diproses') && openShipLines.length > 0
	);
	const canReturn = $derived(
		(status === 'dikirim' || status === 'selesai') && openReturnLines.length > 0
	);
	const canCancelRemaining = $derived(
		(status === 'diproses' || status === 'ditahan') && totalShipped > 0 && openShipLines.length > 0
	);
	const nextStatuses = $derived(
		settableSalesStatuses.filter((next) =>
			canTransitionSalesStatus(status, next, { totalShipped, allShipped })
		)
	);

	const moveLabels: Record<string, string> = {
		retur: 'Retur',
		rusak: 'Barang rusak (retur)',
		penjualan: 'Pengiriman'
	};

	const fillInput = (id: string, value: number) => {
		const input = document.getElementById(id) as HTMLInputElement | null;
		if (input) input.value = String(value);
	};
</script>

<svelte:head><title>{order.number} · Nacel</title></svelte:head>

<div class="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 md:p-8">
	<a
		href={resolve('/(app)/penjualan')}
		class="inline-flex h-11 w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
	>
		<ArrowLeft class="size-4" /> Kembali ke Pesanan
	</a>

	<header class="flex flex-wrap items-start justify-between gap-3">
		<div class="flex flex-col gap-1">
			<div class="flex flex-wrap items-center gap-2">
				<h1 class="text-2xl font-semibold tracking-tight">{order.number}</h1>
				<span
					class="rounded-full px-2.5 py-0.5 text-xs font-medium {salesOrderStatusClasses[status]}"
				>
					{salesOrderStatusLabels[status]}
				</span>
			</div>
			<p class="text-sm text-muted-foreground">
				{salesChannelLabels[channel] ?? order.channel}
				{#if order.externalRef}· Ref. {order.externalRef}{/if}
				· Tanggal {dateLabel(order.orderedOn)}
				{#if order.targetOn}· Target {dateLabel(order.targetOn)}{/if}
			</p>
			{#if order.marketplaceStatus || order.trackingNumber}
				<p class="text-sm text-muted-foreground">
					Marketplace: {order.marketplaceStatus ?? '—'}
					{#if order.courier}· Kurir {order.courier}{/if}
					{#if order.trackingNumber}· Resi {order.trackingNumber}{/if}
					{#if order.shippedAt}· Dikirim {formatDateTime(order.shippedAt, page.data.timezone)}{/if}
				</p>
			{/if}
		</div>

		<div class="flex flex-wrap gap-2">
			{#if canShip}
				{@render shipSheet()}
			{/if}
			{#if canReturn}
				{@render returnSheet()}
			{/if}
			{#if canCancelRemaining}
				{@render cancelRemainingSheet()}
			{/if}
			{#each nextStatuses as next (next)}
				<ActionSheet
					label={next === 'dibatalkan'
						? 'Batalkan'
						: next === 'selesai'
							? 'Tandai selesai'
							: `Tandai ${salesOrderStatusLabels[next].toLowerCase()}`}
					title={`Ubah status ${order.number} ke ${salesOrderStatusLabels[next]}`}
					description={next === 'dibatalkan'
						? 'Pesanan dibatalkan secara final dan tidak bisa dikirim.'
						: next === 'selesai'
							? 'Menandai pesanan selesai setelah semua barang dikirim.'
							: `Status pesanan akan berubah menjadi ${salesOrderStatusLabels[next]}.`}
					action="?/setStatus"
					submitLabel={`Ubah ke ${salesOrderStatusLabels[next]}`}
					variant={next === 'dibatalkan' ? 'outline' : 'outline'}
				>
					{#snippet fields()}
						<input type="hidden" name="status" value={next} />
						<p class="text-sm">
							Pesanan {order.number} ({formatRupiah(order.totalIdr)}).
						</p>
					{/snippet}
				</ActionSheet>
			{/each}
		</div>
	</header>

	<SavedNotice done={form?.done} />

	<section class="flex flex-col gap-1.5 rounded-xl border bg-card p-4">
		<h2 class="text-sm font-medium">Pembeli</h2>
		<p class="text-sm">
			{order.buyerName}
			{#if order.buyerPhone}· {order.buyerPhone}{/if}
			{#if order.buyerHandle}
				{@const kind = order.buyerHandleKind as ChannelKind | null}
				{@const plain = kind === 'whatsapp' || kind === 'telepon' || kind === 'email'}
				· {kind ? `${channelKindLabels[kind]}: ` : ''}{plain ? '' : '@'}{order.buyerHandle.replace(
					/^@+/,
					''
				)}
			{/if}
		</p>
		{#if order.buyerHandle && order.buyerHandleKind && !order.buyerCensored}
			<div class="flex flex-wrap gap-1">
				<ChannelButtons
					name={order.buyerName}
					channels={[
						{
							id: order.id,
							kind: order.buyerHandleKind as ChannelKind,
							value: order.buyerHandle,
							primary: true,
							verified: true
						}
					]}
				/>
			</div>
		{/if}
		{#if order.buyerCensored}
			<p class="text-xs text-amber-800 dark:text-amber-200">
				Pembeli tersensor — tidak digabung otomatis ke kontak.
			</p>
		{:else if order.contactId && order.contactName}
			<p class="text-xs text-muted-foreground">
				Tertaut ke kontak:
				<a class="underline underline-offset-4" href={resolve('/(app)/crm')}>{order.contactName}</a>
			</p>
		{/if}
	</section>

	<section class="flex flex-col gap-2">
		<h2 class="text-sm font-medium">Daftar barang (baca-saja)</h2>

		<div class="hidden overflow-x-auto rounded-xl border bg-card md:block">
			<table class="w-full text-left text-sm">
				<thead class="border-b bg-muted/40 text-xs text-muted-foreground">
					<tr>
						<th class="px-4 py-3 font-medium">Produk / SKU</th>
						<th class="px-4 py-3 text-right font-medium">Jumlah</th>
						<th class="px-4 py-3 text-right font-medium">Terkirim</th>
						<th class="px-4 py-3 text-right font-medium">Diretur</th>
						<th class="px-4 py-3 text-right font-medium">Subtotal</th>
					</tr>
				</thead>
				<tbody class="divide-y">
					{#each order.lines as line (line.id)}
						{@const lineSubtotal = Math.round(
							(Number(line.qty) - Number(line.canceledQty)) * line.unitPriceIdr
						)}
						<tr>
							<td class="px-4 py-3">
								<div class="font-medium">{line.productName}</div>
								<div class="text-xs text-muted-foreground">
									{#if line.sku}{line.sku} ·
									{/if}{formatRupiah(line.unitPriceIdr)} / {line.unit}
								</div>
							</td>
							<td class="px-4 py-3 text-right tabular-nums">
								{formatQty(line.qty)}
								{line.unit}
								{#if Number(line.canceledQty) > 0}
									<div class="text-xs text-muted-foreground">
										Dibatalkan {formatQty(line.canceledQty)}
									</div>
								{/if}
							</td>
							<td class="px-4 py-3 text-right tabular-nums">
								{formatQty(line.shippedQty)}
								{line.unit}
							</td>
							<td class="px-4 py-3 text-right tabular-nums">
								{formatQty(line.returnedQty)}
								{line.unit}
							</td>
							<td class="px-4 py-3 text-right font-medium tabular-nums">
								{formatRupiah(lineSubtotal)}
							</td>
						</tr>
					{/each}
					<tr class="font-medium">
						<td class="px-4 py-3" colspan={4}>Total</td>
						<td class="px-4 py-3 text-right tabular-nums">{formatRupiah(order.totalIdr)}</td>
					</tr>
				</tbody>
			</table>
		</div>

		<ul class="flex flex-col divide-y rounded-xl border bg-card md:hidden">
			{#each order.lines as line (line.id)}
				{@const lineSubtotal = Math.round(
					(Number(line.qty) - Number(line.canceledQty)) * line.unitPriceIdr
				)}
				<li class="flex flex-col gap-1 px-4 py-3">
					<div class="flex items-center justify-between gap-2">
						<span class="min-w-0 truncate font-medium">{line.productName}</span>
						<span class="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums">
							{formatQty(line.shippedQty)}/{formatQty(line.qty)} kirim
						</span>
					</div>
					<div class="flex items-center justify-between gap-2 text-xs text-muted-foreground">
						<span>
							{formatQty(line.qty)}
							{line.unit}
							{#if Number(line.returnedQty) > 0}· Retur {formatQty(line.returnedQty)}{/if}
							{#if Number(line.canceledQty) > 0}· Dibatalkan {formatQty(line.canceledQty)}{/if}
						</span>
						<span class="text-sm font-medium text-foreground tabular-nums">
							{formatRupiah(lineSubtotal)}
						</span>
					</div>
				</li>
			{/each}
			<li class="flex justify-between px-4 py-3 text-sm font-medium">
				<span>Total</span>
				<span class="tabular-nums">{formatRupiah(order.totalIdr)}</span>
			</li>
		</ul>
	</section>

	{#if order.note}
		<p class="text-sm text-muted-foreground">Catatan: {order.note}</p>
	{/if}

	<section class="flex flex-col gap-2">
		<h2 class="text-sm font-medium">Riwayat pergerakan stok</h2>
		{#if order.movements.length === 0}
			<p class="rounded-xl border border-dashed p-4 text-sm text-muted-foreground">
				Belum ada pergerakan stok untuk pesanan ini.
			</p>
		{:else}
			<ul class="flex flex-col divide-y rounded-xl border bg-card">
				{#each order.movements as move (move.id)}
					<li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm">
						<div class="flex min-w-0 flex-col">
							<span class="font-medium">
								{moveLabels[move.reason] ?? 'Pengiriman'} · {move.productName}
							</span>
							<span class="text-xs text-muted-foreground">
								{formatDateTime(move.occurredAt, page.data.timezone)}
								{#if move.locationName}· {move.locationName}{/if}
								{#if move.batch}· Batch {move.batch}{/if}
								{#if move.expiresOn}· Exp {dateLabel(move.expiresOn)}{/if}
							</span>
						</div>
						<span class="font-medium tabular-nums">
							{Number(move.qtyDelta) > 0 ? '+' : ''}{formatQty(move.qtyDelta)}
							{move.unit}
						</span>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</div>

{#snippet shipSheet()}
	<ActionSheet
		label="Kirim barang"
		title={`Kirim barang ${order.number}`}
		description="Kosongkan lokasi/batch untuk potong stok otomatis secara FEFO."
		action="?/ship"
		submitLabel="Kirim barang"
	>
		{#snippet fields()}
			{#each openShipLines as line (line.id)}
				<fieldset class="flex flex-col gap-2 rounded-lg border p-3">
					<legend class="px-1 text-sm font-medium">{line.productName}</legend>
					<input type="hidden" name="lineId" value={line.id} />
					<Field
						label={`Jumlah kirim (sisa ${formatQty(remainingToShip(line))} ${line.unit})`}
						id={`kirim-qty-${line.id}`}
					>
						<Input
							id={`kirim-qty-${line.id}`}
							name="qty"
							inputmode="decimal"
							class="h-11 text-base md:text-sm"
						/>
					</Field>
					<Button
						type="button"
						variant="outline"
						size="sm"
						class="h-11 w-fit"
						onclick={() => fillInput(`kirim-qty-${line.id}`, remainingToShip(line))}
					>
						Isi sisa kirim
					</Button>
					{#if data.locations.length > 0}
						<Field label="Lokasi (opsional, bawaan FEFO)" id={`kirim-lokasi-${line.id}`}>
							<Select
								id={`kirim-lokasi-${line.id}`}
								name="locationId"
								class="h-11 text-base md:text-sm"
							>
								<option value="">Otomatis FEFO</option>
								{#each data.locations as location (location.id)}
									<option value={location.id}>{paths.get(location.id)}</option>
								{/each}
							</Select>
						</Field>
					{/if}
					<Field label="Batch (opsional)" id={`kirim-batch-${line.id}`}>
						<Input
							id={`kirim-batch-${line.id}`}
							name="batch"
							maxlength={60}
							class="h-11 text-base md:text-sm"
						/>
					</Field>
					<Field label="Kedaluwarsa (opsional)" id={`kirim-exp-${line.id}`}>
						<Input
							id={`kirim-exp-${line.id}`}
							name="expiresOn"
							type="date"
							class="h-11 text-base md:text-sm"
						/>
					</Field>
				</fieldset>
			{/each}
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet returnSheet()}
	<ActionSheet
		label="Retur"
		title={`Catat retur ${order.number}`}
		description="Kosongkan lokasi/batch untuk mengembalikan stok otomatis ke bucket pengiriman asal."
		action="?/returnOrder"
		submitLabel="Catat retur"
		variant="outline"
	>
		{#snippet fields()}
			{#each openReturnLines as line (line.id)}
				<fieldset class="flex flex-col gap-2 rounded-lg border p-3">
					<legend class="px-1 text-sm font-medium">{line.productName}</legend>
					<input type="hidden" name="lineId" value={line.id} />
					<Field
						label={`Jumlah retur (maks ${formatQty(remainingToReturn(line))} ${line.unit})`}
						id={`retur-qty-${line.id}`}
					>
						<Input
							id={`retur-qty-${line.id}`}
							name="qty"
							inputmode="decimal"
							class="h-11 text-base md:text-sm"
						/>
					</Field>
					<Button
						type="button"
						variant="outline"
						size="sm"
						class="h-11 w-fit"
						onclick={() => fillInput(`retur-qty-${line.id}`, remainingToReturn(line))}
					>
						Isi semua terkirim
					</Button>
					<Field label="Kondisi barang" id={`retur-kondisi-${line.id}`}>
						<Select
							id={`retur-kondisi-${line.id}`}
							name="condition"
							class="h-11 text-base md:text-sm"
						>
							<option value="baik">Baik, kembali ke stok</option>
							<option value="rusak">Rusak, tidak masuk stok jual</option>
						</Select>
					</Field>
					{#if data.locations.length > 0}
						<Field label="Lokasi asal (opsional)" id={`retur-lokasi-${line.id}`}>
							<Select
								id={`retur-lokasi-${line.id}`}
								name="locationId"
								class="h-11 text-base md:text-sm"
							>
								<option value="">Otomatis bucket asal</option>
								{#each data.locations as location (location.id)}
									<option value={location.id}>{paths.get(location.id)}</option>
								{/each}
							</Select>
						</Field>
					{/if}
					<Field label="Batch asal (opsional)" id={`retur-batch-${line.id}`}>
						<Input
							id={`retur-batch-${line.id}`}
							name="batch"
							maxlength={60}
							class="h-11 text-base md:text-sm"
						/>
					</Field>
					<Field label="Kedaluwarsa asal (opsional)" id={`retur-exp-${line.id}`}>
						<Input
							id={`retur-exp-${line.id}`}
							name="expiresOn"
							type="date"
							class="h-11 text-base md:text-sm"
						/>
					</Field>
				</fieldset>
			{/each}
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet cancelRemainingSheet()}
	<ActionSheet
		label="Batalkan sisa"
		title={`Batalkan sisa ${order.number}`}
		description="Sisa barang yang belum terkirim dibatalkan, stok yang dialokasikan dilepas, dan total pesanan menjadi sebesar yang sudah terkirim."
		action="?/cancelRemaining"
		submitLabel="Batalkan sisa"
		variant="outline"
	>
		{#snippet fields()}
			<ul class="flex flex-col gap-1 text-sm">
				{#each openShipLines as line (line.id)}
					<li>
						{line.productName}: sisa {formatQty(remainingToShip(line))}
						{line.unit} dibatalkan
					</li>
				{/each}
			</ul>
		{/snippet}
	</ActionSheet>
{/snippet}
