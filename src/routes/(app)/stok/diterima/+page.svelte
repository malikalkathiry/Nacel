<script lang="ts">
	import PackageCheck from '@lucide/svelte/icons/package-check';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { formatDateTime } from '#lib/format.js';
	import { locationPaths } from '#lib/locations.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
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
	hasData={data.items.length > 0}
>
	<ul class="flex flex-col divide-y rounded-xl border bg-card">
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
							formatDateTime(item.occurredAt)
						]
							.filter(Boolean)
							.join(' · ')}
					</span>
				</div>
				<span class="font-medium tabular-nums">+{number(item.qty)} {item.unit}</span>
			</li>
		{/each}
	</ul>
</ModulePage>
