<script lang="ts">
	import { resolve } from '$app/paths';
	import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { dashboardPeriods } from '#lib/dashboard.js';
	import { formatRupiah } from '#lib/format.js';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	const summary = $derived(data.summary);

	const cards = $derived([
		{
			label: `Penjualan ${data.days} hari terakhir`,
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

	const peak = $derived(Math.max(...summary.salesByDay.map((day) => day.totalIdr), 1));
	const chartWidth = 600;
	const chartHeight = 140;
	const barWidth = $derived(chartWidth / summary.salesByDay.length);
	const shortDate = (iso: string) => `${Number(iso.slice(8))}/${Number(iso.slice(5, 7))}`;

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
	{#snippet emptyAction()}
		<Button variant="outline" href={resolve('/(app)/koneksi')} class="h-11">
			Atur rekening &amp; kanal di Koneksi
		</Button>
	{/snippet}
	<nav class="flex flex-wrap items-center gap-2" aria-label="Periode ringkasan">
		<span class="text-sm text-muted-foreground">Periode</span>
		{#each dashboardPeriods as period (period)}
			<a
				href="{resolve('/(app)')}?hari={period}"
				aria-current={period === data.days ? 'true' : undefined}
				class="inline-flex h-11 min-w-16 items-center justify-center rounded-lg border px-4 text-sm font-medium aria-[current=true]:bg-primary aria-[current=true]:text-primary-foreground"
			>
				{period} hari
			</a>
		{/each}
	</nav>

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

	<section
		class="flex flex-col gap-3 rounded-xl border bg-card p-5"
		aria-labelledby="grafik-penjualan"
	>
		<h2 id="grafik-penjualan" class="text-base font-medium">Penjualan harian</h2>
		<svg
			viewBox="0 0 {chartWidth} {chartHeight}"
			class="h-40 w-full text-primary"
			role="img"
			aria-label="Grafik batang penjualan harian {data.days} hari terakhir, tertinggi {formatRupiah(
				peak
			)}"
			preserveAspectRatio="none"
		>
			{#each summary.salesByDay as day, index (day.date)}
				{@const height = (day.totalIdr / peak) * (chartHeight - 4)}
				<rect
					x={index * barWidth + barWidth * 0.12}
					y={chartHeight - height}
					width={barWidth * 0.76}
					{height}
					rx="2"
					fill="currentColor"
				>
					<title>{shortDate(day.date)}: {formatRupiah(day.totalIdr)}</title>
				</rect>
			{/each}
		</svg>
		<div class="flex justify-between text-xs text-muted-foreground">
			<span>{shortDate(summary.salesByDay[0].date)}</span>
			<span>Tertinggi {formatRupiah(peak === 1 ? 0 : peak)}</span>
			<span>{shortDate(summary.salesByDay[summary.salesByDay.length - 1].date)}</span>
		</div>
	</section>
</ModulePage>
