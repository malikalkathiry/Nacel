<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import ClipboardList from '@lucide/svelte/icons/clipboard-list';
	import Plus from '@lucide/svelte/icons/plus';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { formatRupiah, poStatusClasses, poStatusLabels } from '#lib/format.js';
	import HoverGlide from '#lib/components/HoverGlide.svelte';
	import { HoverHighlight } from '#lib/hover-highlight.svelte.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const rowGlide = new HoverHighlight();

	let filter = $state('semua');
	const statuses = $derived([...new Set(data.orders.map((order) => order.status))]);
	const filters = $derived([
		['semua', 'Semua'],
		...statuses.map((status) => [status, poStatusLabels[status] ?? status])
	]);
	const visible = $derived(
		data.orders.filter((order) => filter === 'semua' || order.status === filter)
	);
</script>

<ModulePage
	done={page.state.dibuat ? 'draf PO baru' : undefined}
	title="Pesanan pembelian"
	description="Draf, pesan, dan terima barang dari pemasok."
	emptyTitle="Belum ada pesanan pembelian"
	emptyDescription="Buat PO pertamamu setelah ada pemasok dan produk, atau minta agen menyiapkannya."
	agentRequest={{ label: 'Minta agen membuat PO', prompt: 'Buat draf PO restok untuk ' }}
	icon={ClipboardList}
	hasData={true}
>
	{#snippet actions()}
		{@render create()}
	{/snippet}
	{#snippet emptyAction()}
		{@render create()}
	{/snippet}

	{#if data.orders.length > 0}
		<div class="mb-3 flex flex-wrap gap-2" role="group" aria-label="Saring pesanan">
			{#each filters as [value, label] (value)}
				<Button
					class="h-11"
					size="sm"
					variant={filter === value ? 'default' : 'outline'}
					aria-pressed={filter === value}
					onclick={() => (filter = value)}
				>
					{label}
				</Button>
			{/each}
		</div>
	{/if}
	<div class="relative hidden overflow-x-auto rounded-xl border bg-card md:block">
		<HoverGlide highlight={rowGlide} class="bg-row-hover" />
		<table class="relative w-full text-left text-sm">
			<thead class="border-b bg-muted/40 text-xs text-muted-foreground">
				<tr>
					<th class="px-4 py-3 font-medium">No. PO</th>
					<th class="px-4 py-3 font-medium">Pemasok</th>
					<th class="px-4 py-3 font-medium">Item diterima</th>
					<th class="px-4 py-3 font-medium">Tiba</th>
					<th class="px-4 py-3 text-right font-medium">Total</th>
					<th class="px-4 py-3 font-medium">Status</th>
				</tr>
			</thead>
			<tbody class="divide-y" data-glide onmouseleave={rowGlide.hide} onfocusout={rowGlide.hide}>
				{#if visible.length === 0}
					<tr>
						<td colspan="6" class="px-4 py-10 text-center text-sm text-muted-foreground">
							{data.orders.length === 0
								? 'Belum ada pesanan pembelian. Buat PO setelah ada pemasok dan produk untuk mengisi kolom di atas.'
								: 'Tidak ada pesanan pada saringan ini.'}
						</td>
					</tr>
				{:else}
					{#each visible as order (order.id)}
						<tr onmouseenter={rowGlide.move} onfocusin={rowGlide.move}>
							<td class="px-4 py-3 font-medium">
								<a
									href={resolve('/(app)/stok/po/[id]', { id: order.id })}
									class="inline-flex min-h-11 items-center underline-offset-4 hover:underline"
								>
									{order.number}
								</a>
							</td>
							<td class="px-4 py-3">{order.supplierName}</td>
							<td class="px-4 py-3 text-muted-foreground tabular-nums">
								{order.receivedLines}/{order.lineCount} item
							</td>
							<td class="px-4 py-3 text-muted-foreground">{order.expectedOn ?? '—'}</td>
							<td class="px-4 py-3 text-right font-medium tabular-nums">
								{formatRupiah(order.totalIdr)}
							</td>
							<td class="px-4 py-3">
								<span
									class="inline-block rounded-full px-2 py-0.5 text-xs font-medium {poStatusClasses[
										order.status
									]}"
								>
									{poStatusLabels[order.status] ?? order.status}
								</span>
							</td>
						</tr>
					{/each}
				{/if}
			</tbody>
		</table>
	</div>

	{#if visible.length === 0}
		<p
			class="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground md:hidden"
		>
			{data.orders.length === 0
				? 'Belum ada pesanan pembelian.'
				: 'Tidak ada pesanan pada saringan ini.'}
		</p>
	{:else}
		<ul class="flex flex-col divide-y rounded-xl border bg-card md:hidden">
			{#each visible as order (order.id)}
				<li>
					<a
						href={resolve('/(app)/stok/po/[id]', { id: order.id })}
						class="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-muted/50"
					>
						<div class="flex min-w-0 flex-col">
							<span class="font-medium">{order.number}</span>
							<span class="truncate text-xs text-muted-foreground">
								{order.supplierName} · {order.receivedLines}/{order.lineCount} item diterima
								{#if order.expectedOn}· Tiba {order.expectedOn}{/if}
							</span>
						</div>
						<div class="flex items-center gap-3">
							<span class="font-medium tabular-nums">{formatRupiah(order.totalIdr)}</span>
							<span
								class="rounded-full px-2 py-0.5 text-xs font-medium {poStatusClasses[order.status]}"
							>
								{poStatusLabels[order.status] ?? order.status}
							</span>
						</div>
					</a>
				</li>
			{/each}
		</ul>
	{/if}
</ModulePage>

{#snippet create()}
	<Button href={resolve('/(app)/stok/po/baru')} class="h-11">
		<Plus class="size-4" />
		Buat PO
	</Button>
{/snippet}
