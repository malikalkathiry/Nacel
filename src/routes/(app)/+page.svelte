<script lang="ts">
	import { resolve } from '$app/paths';
	import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { SALES_WINDOW_DAYS } from '#lib/dashboard.js';
	import { formatRupiah } from '#lib/format.js';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	const summary = $derived(data.summary);

	const cards = $derived([
		{
			label: `Penjualan ${SALES_WINDOW_DAYS} hari terakhir`,
			value: formatRupiah(summary.salesTotalIdr),
			note: `${summary.salesOrderCount} pesanan, ${summary.salesOpenCount} belum selesai`,
			href: resolve('/(app)/penjualan')
		},
		{
			label: 'Saldo kas dan bank',
			value: formatRupiah(summary.cashBalanceIdr),
			note: `${summary.cashAccountCount} rekening, ${summary.cashUncategorizedCount} transaksi belum dikategorikan`,
			href: resolve('/(app)/kas')
		},
		{
			label: 'Menunggu persetujuan',
			value: String(summary.pendingApprovals),
			note: 'Usulan agen dan perubahan berdampak',
			href: resolve('/(app)/persetujuan')
		},
		{
			label: 'Posting terjadwal',
			value: String(summary.scheduledPostCount),
			note: `${summary.draftPostCount} draf belum dijadwalkan`,
			href: resolve('/(app)/medsos')
		}
	]);

	const hasData = $derived(
		summary.salesOrderCount +
			summary.salesOpenCount +
			summary.cashAccountCount +
			summary.pendingApprovals +
			summary.scheduledPostCount +
			summary.draftPostCount >
			0
	);
</script>

<ModulePage
	title="Dashboard"
	description="Ringkasan keadaan usaha dan hal yang menunggu persetujuanmu."
	emptyTitle="Belum ada data"
	emptyDescription="Setelah ada pesanan, stok, dan persetujuan, ringkasannya tampil di sini."
	agentRequest={{ label: 'Minta agen mencatat produk pertama', prompt: 'Catat produk baru: ' }}
	icon={LayoutDashboard}
	{hasData}
>
	<ul class="grid gap-4 sm:grid-cols-2">
		{#each cards as card (card.label)}
			<li>
				<a
					href={card.href}
					class="flex min-h-11 flex-col gap-1 rounded-xl border bg-card p-5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
				>
					<span class="text-sm text-muted-foreground">{card.label}</span>
					<span class="text-2xl font-semibold tracking-tight tabular-nums">{card.value}</span>
					<span class="text-xs text-muted-foreground">{card.note}</span>
				</a>
			</li>
		{/each}
	</ul>
</ModulePage>
