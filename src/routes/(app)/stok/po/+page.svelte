<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import ClipboardList from '@lucide/svelte/icons/clipboard-list';
	import Plus from '@lucide/svelte/icons/plus';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { formatRupiah, poStatusClasses, poStatusLabels } from '#lib/format.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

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
	title="Pesanan pembelian"
	description="Draf, pesan, dan terima barang dari pemasok."
	emptyTitle="Belum ada pesanan pembelian"
	emptyDescription="Buat PO pertamamu setelah ada pemasok dan produk, atau minta agen menyiapkannya."
	agentRequest={{ label: 'Minta agen membuat PO', prompt: 'Buat draf PO restok untuk ' }}
	icon={ClipboardList}
	hasData={data.orders.length > 0}
>
	{#snippet actions()}
		{@render create()}
	{/snippet}
	{#snippet emptyAction()}
		{@render create()}
	{/snippet}

	<SavedNotice done={page.state.dibuat ? 'draf PO baru' : undefined} />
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
	{#if visible.length === 0}
		<p class="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
			Tidak ada pesanan pada saringan ini.
		</p>
	{:else}
		<ul class="flex flex-col divide-y rounded-xl border bg-card">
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
