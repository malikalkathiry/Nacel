<script lang="ts">
	import { page } from '$app/state';
	import PackageCheck from '@lucide/svelte/icons/package-check';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { formatDateTime } from '#lib/format.js';
	import { locationPaths } from '#lib/locations.js';
	import HoverGlide from '#lib/components/HoverGlide.svelte';
	import { HoverHighlight } from '#lib/hover-highlight.svelte.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const rowGlide = new HoverHighlight();
	const paths = $derived(locationPaths(data.locations));
	const number = (value: string) =>
		new Intl.NumberFormat('id-ID', { maximumFractionDigits: 3 }).format(Number(value));
</script>

<ModulePage
	title="Barang diterima"
	description="Riwayat barang yang datang dari pesanan pembelian."
	emptyTitle="Belum ada barang diterima"
	emptyDescription="Barang yang diterima lewat PO akan tercatat di sini."
	agentRequest={{ label: 'Minta agen mencatat penerimaan', prompt: 'Terima barang untuk PO ' }}
	icon={PackageCheck}
	hasData={true}
>
	<div class="relative hidden overflow-x-auto rounded-xl border bg-card md:block">
		<HoverGlide highlight={rowGlide} class="bg-row-hover" />
		<table class="relative w-full text-left text-sm">
			<thead class="border-b bg-muted/40 text-xs text-muted-foreground">
				<tr>
					<th class="px-4 py-3 font-medium">Produk</th>
					<th class="px-4 py-3 font-medium">No. PO</th>
					<th class="px-4 py-3 font-medium">Pemasok</th>
					<th class="px-4 py-3 font-medium">Lokasi &amp; batch</th>
					<th class="px-4 py-3 font-medium">Waktu diterima</th>
					<th class="px-4 py-3 text-right font-medium">Jumlah</th>
				</tr>
			</thead>
			<tbody class="divide-y" data-glide onmouseleave={rowGlide.hide} onfocusout={rowGlide.hide}>
				{#if data.items.length === 0}
					<tr>
						<td colspan="6" class="px-4 py-10 text-center text-sm text-muted-foreground">
							Belum ada barang diterima. Barang yang diterima lewat PO akan tercatat di kolom di
							atas.
						</td>
					</tr>
				{:else}
					{#each data.items as item (item.id)}
						<tr onmouseenter={rowGlide.move} onfocusin={rowGlide.move}>
							<td class="px-4 py-3 font-medium">{item.productName}</td>
							<td class="px-4 py-3 text-muted-foreground">{item.poNumber}</td>
							<td class="px-4 py-3 text-muted-foreground">{item.supplierName}</td>
							<td class="px-4 py-3 text-xs text-muted-foreground">
								{[
									item.locationId ? paths.get(item.locationId) : null,
									item.batch ? `Batch ${item.batch}` : null,
									item.expiresOn ? `Kedaluwarsa ${item.expiresOn}` : null
								]
									.filter(Boolean)
									.join(' · ') || '—'}
							</td>
							<td class="px-4 py-3 text-muted-foreground">
								{formatDateTime(item.occurredAt, page.data.timezone)}
							</td>
							<td class="px-4 py-3 text-right font-medium tabular-nums">
								+{number(item.qty)}
								{item.unit}
							</td>
						</tr>
					{/each}
				{/if}
			</tbody>
		</table>
	</div>

	{#if data.items.length === 0}
		<p
			class="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground md:hidden"
		>
			Belum ada barang diterima. Barang yang diterima lewat PO akan tercatat di sini.
		</p>
	{:else}
		<ul class="flex flex-col divide-y rounded-xl border bg-card md:hidden">
			{#each data.items as item (item.id)}
				<li class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
					<div class="flex min-w-0 flex-col">
						<span class="truncate font-medium">{item.productName}</span>
						<span class="text-xs text-muted-foreground">
							{[
								item.poNumber,
								item.supplierName,
								item.locationId ? paths.get(item.locationId) : null,
								item.batch ? `Batch ${item.batch}` : null,
								item.expiresOn ? `Kedaluwarsa ${item.expiresOn}` : null,
								formatDateTime(item.occurredAt, page.data.timezone)
							]
								.filter(Boolean)
								.join(' · ')}
						</span>
					</div>
					<span class="font-medium tabular-nums">+{number(item.qty)} {item.unit}</span>
				</li>
			{/each}
		</ul>
	{/if}
</ModulePage>
