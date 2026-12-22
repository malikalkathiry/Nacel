<script lang="ts">
	import { resolve } from '$app/paths';
	import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { dashboardPeriods } from '#lib/dashboard.js';
	import { formatRupiah } from '#lib/format.js';
	import { HoverHighlight } from '#lib/hover-highlight.svelte.js';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	const summary = $derived(data.summary);
	const periodHighlight = new HoverHighlight();
	const cardHighlight = new HoverHighlight();
	const glide =
		'pointer-events-none absolute top-0 left-0 transition-[transform,width,height,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none';

	const cards = $derived([
		{
			title: 'Penjualan & pesanan',
			value: formatRupiah(summary.salesTotalIdr),
			unit: `${data.days} hari terakhir`,
			rows: [
				{ label: 'Total pesanan', value: `${summary.salesOrderCount} pesanan` },
				{ label: 'Belum selesai', value: `${summary.salesOpenCount} pesanan` }
			],
			href: resolve('/(app)/penjualan')
		},
		{
			title: 'Stok & pembelian',
			value: String(summary.productCount),
			unit: 'produk aktif',
			rows: [
				{ label: 'SKU menipis', value: `${summary.lowStockCount} SKU` },
				{ label: 'PO berjalan', value: `${summary.openPoCount} PO` }
			],
			href: resolve('/(app)/stok')
		},
		{
			title: 'Medsos & engagement',
			value: String(summary.scheduledPostCount),
			unit: 'posting terjadwal',
			rows: [
				{ label: 'Kanal aktif', value: `${summary.activeSocialChannels} kanal` },
				{ label: 'Draf posting', value: `${summary.draftPostCount} draf` }
			],
			href: resolve('/(app)/medsos')
		},
		{
			title: 'Kas & pembukuan',
			value: formatRupiah(summary.cashBalanceIdr),
			unit: 'saldo kas & bank',
			rows: [
				{ label: 'Rekening aktif', value: `${summary.cashAccountCount} rekening` },
				{ label: 'Belum dikategorikan', value: `${summary.cashUncategorizedCount} transaksi` }
			],
			href: resolve('/(app)/kas')
		},
		{
			title: 'Staf & shift',
			value: `${summary.todayShiftCount}/${summary.staffCount}`,
			unit: 'staf terjadwal hari ini',
			rows: [
				{ label: 'Staf aktif', value: `${summary.staffCount} orang` },
				{ label: 'Shift draf', value: `${summary.draftShiftCount} shift` }
			],
			href: resolve('/(app)/shift')
		},
		{
			title: 'Pelanggan (CRM)',
			value: String(summary.contactCount),
			unit: 'kontak terdaftar',
			rows: [
				{ label: 'Lead aktif', value: `${summary.openLeadCount} lead` },
				{ label: 'Deal berjalan', value: `${summary.openDealCount} deal` }
			],
			href: resolve('/(app)/crm')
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
			summary.draftPostCount +
			summary.productCount +
			summary.staffCount +
			summary.contactCount >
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
	<div class="flex flex-wrap items-center justify-between gap-3">
		<nav
			bind:this={periodHighlight.container}
			onmouseleave={periodHighlight.hide}
			class="relative flex flex-wrap items-center gap-2"
			aria-label="Periode ringkasan"
		>
			<div
				aria-hidden="true"
				class="{glide} rounded-lg bg-accent"
				style={periodHighlight.style()}
			></div>
			<span class="text-sm text-muted-foreground">Periode</span>
			{#each dashboardPeriods as period (period)}
				<a
					href="{resolve('/(app)')}?hari={period}"
					onmouseenter={periodHighlight.move}
					onfocus={periodHighlight.move}
					aria-current={period === data.days ? 'true' : undefined}
					class="relative z-10 inline-flex h-11 min-w-16 items-center justify-center rounded-lg border px-4 text-sm font-medium transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] active:scale-[0.98] aria-[current=true]:bg-primary aria-[current=true]:text-primary-foreground"
				>
					{period} hari
				</a>
			{/each}
		</nav>
		<a
			href={resolve('/(app)/persetujuan')}
			class="inline-flex h-11 items-center gap-2 rounded-lg border bg-card px-4 text-sm font-medium hover:bg-muted/60"
		>
			<span>Menunggu persetujuan</span>
			<span
				class="inline-flex min-w-6 items-center justify-center rounded-full bg-primary px-2 py-0.5 text-xs font-semibold text-primary-foreground tabular-nums"
			>
				{summary.pendingApprovals}
			</span>
		</a>
	</div>

	<ul
		bind:this={cardHighlight.container}
		onmouseleave={cardHighlight.hide}
		class="relative grid gap-4 sm:grid-cols-2 lg:grid-cols-3"
	>
		{#each cards as card (card.title)}
			<li>
				<a
					href={card.href}
					onmouseenter={cardHighlight.move}
					onfocus={cardHighlight.move}
					class="group flex h-full min-h-11 flex-col justify-between gap-3 rounded-xl border bg-card p-5 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
				>
					<div class="flex items-center justify-between gap-2">
						<span
							class="text-sm font-medium text-foreground transition-transform duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-0.5"
						>
							{card.title}
						</span>
						<span
							class="shrink-0 text-xs whitespace-nowrap text-muted-foreground transition-[color,transform] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] group-hover:translate-x-0.5 group-hover:text-primary"
						>
							Buka &rsaquo;
						</span>
					</div>
					<div class="flex flex-wrap items-baseline gap-x-2">
						<span class="text-2xl font-semibold tracking-tight tabular-nums">{card.value}</span>
						<span class="text-xs text-muted-foreground">{card.unit}</span>
					</div>
					<div class="flex flex-col gap-1 border-t pt-2.5 text-xs">
						{#each card.rows as row (row.label)}
							<div class="flex items-center justify-between gap-2">
								<span class="text-muted-foreground">{row.label}</span>
								<span class="font-medium whitespace-nowrap text-foreground tabular-nums">
									{row.value}
								</span>
							</div>
						{/each}
					</div>
				</a>
			</li>
		{/each}
		<li
			aria-hidden="true"
			class="{glide} rounded-xl bg-primary/[0.06] ring-1 ring-primary/35"
			style={cardHighlight.style()}
		></li>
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
