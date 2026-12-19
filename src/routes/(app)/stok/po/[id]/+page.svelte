<script lang="ts">
	import { resolve } from '$app/paths';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import Copy from '@lucide/svelte/icons/copy';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { formatRupiah, poStatusLabels } from '#lib/format.js';
	import { locationPaths } from '#lib/locations.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	let copied = $state(false);
	let copyFailed = $state(false);
	const paths = $derived(locationPaths(data.locations));

	const order = $derived(data.order);
	const number = (value: string) =>
		new Intl.NumberFormat('id-ID', { maximumFractionDigits: 3 }).format(Number(value));
	const remaining = (line: PageProps['data']['order']['lines'][number]) =>
		Number(line.qty) - Number(line.receivedQty);
	const openLines = $derived(order.lines.filter((line) => remaining(line) > 0));
	const message = $derived(
		[
			`Halo ${order.supplierName}, saya ingin memesan (${order.number}):`,
			...order.lines.map(
				(line) =>
					`- ${line.productName}: ${number(line.qty)} ${line.unit} @ ${formatRupiah(line.unitPriceIdr)}`
			),
			`Total ${formatRupiah(order.totalIdr)}.`,
			'Mohon konfirmasi ketersediaan dan estimasi pengiriman. Terima kasih.'
		].join('\n')
	);

	const copy = async () => {
		copyFailed = false;
		try {
			await navigator.clipboard.writeText(message);
			copied = true;
			setTimeout(() => (copied = false), 2500);
		} catch {
			copyFailed = true;
		}
	};
	const fillRemaining = (line: PageProps['data']['order']['lines'][number]) => {
		const input = document.getElementById(`terima-qty-${line.id}`) as HTMLInputElement | null;
		if (input) input.value = String(remaining(line));
	};
</script>

<svelte:head><title>{order.number} · Nacel</title></svelte:head>

<div class="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 md:p-8">
	<a
		href={resolve('/(app)/stok/po')}
		class="inline-flex h-11 w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
	>
		<ArrowLeft class="size-4" /> Semua pesanan
	</a>
	<header class="flex flex-wrap items-start justify-between gap-3">
		<div class="flex flex-col gap-1">
			<h1 class="text-2xl font-semibold tracking-tight">{order.number}</h1>
			<p class="text-sm text-muted-foreground">
				{order.supplierName} · {poStatusLabels[order.status] ?? order.status}
				{#if order.expectedOn}· Tiba {order.expectedOn}{/if}
			</p>
		</div>
		<div class="flex flex-wrap gap-2">
			{#if order.status === 'draf'}
				{@render place()}
			{:else if order.status === 'dipesan'}
				{@render receive()}
			{/if}
		</div>
	</header>

	<SavedNotice done={form?.done} />

	<ul class="flex flex-col divide-y rounded-xl border bg-card">
		{#each order.lines as line (line.id)}
			<li class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
				<div class="flex min-w-0 flex-col">
					<span class="truncate font-medium">{line.productName}</span>
					<span class="text-xs text-muted-foreground">
						{formatRupiah(line.unitPriceIdr)} per {line.unit}
					</span>
				</div>
				<span class="text-sm tabular-nums">
					Diterima {number(line.receivedQty)} / {number(line.qty)}
					{line.unit}
				</span>
			</li>
		{/each}
		<li class="flex justify-between px-4 py-3 font-medium">
			<span>Total</span>
			<span class="tabular-nums">{formatRupiah(order.totalIdr)}</span>
		</li>
	</ul>
	{#if order.note}<p class="text-sm text-muted-foreground">Catatan: {order.note}</p>{/if}

	{#if order.status === 'draf' || order.status === 'dipesan'}
		<section class="flex flex-col gap-2 rounded-xl border bg-card p-4">
			<h2 class="text-sm font-medium">Teks pesan untuk pemasok</h2>
			<p class="text-xs text-muted-foreground">
				Nacel tidak mengirim apa pun ke pemasok. Salin teks ini dan kirim sendiri.
			</p>
			<pre class="rounded-lg bg-muted p-3 text-sm whitespace-pre-wrap">{message}</pre>
			<Button type="button" variant="outline" class="h-11 w-fit" onclick={copy}>
				<Copy class="size-4" />
				{copied ? 'Tersalin' : 'Salin teks'}
			</Button>
			{#if copyFailed}
				<p class="text-xs text-destructive" role="alert">
					Peramban menolak menyalin. Blok teks di atas lalu salin manual.
				</p>
			{/if}
		</section>
	{/if}
</div>

{#snippet place()}
	<ActionSheet
		label="Pesan PO"
		title={`Pesan ${order.number}`}
		description="Status PO berubah menjadi Dipesan. Stok belum berubah, dan tidak ada pesan terkirim ke pemasok."
		action="?/place"
		submitLabel="Tandai dipesan"
	>
		{#snippet fields()}
			<p class="text-sm">
				{order.lines.length} barang, total {formatRupiah(order.totalIdr)} ke {order.supplierName}.
			</p>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet receive()}
	<ActionSheet
		label="Terima barang"
		title={`Terima barang ${order.number}`}
		description="Isi jumlah yang benar-benar datang. Stok bertambah sesuai jumlah itu, dan PO selesai bila semua baris sudah penuh."
		action="?/receive"
		submitLabel="Simpan penerimaan"
	>
		{#snippet fields()}
			{#each openLines as line (line.id)}
				<fieldset class="flex flex-col gap-2 rounded-lg border p-3">
					<legend class="px-1 text-sm font-medium">{line.productName}</legend>
					<input type="hidden" name="lineId" value={line.id} />
					<Field
						label={`Jumlah datang (sisa ${number(String(remaining(line)))} ${line.unit})`}
						id={`terima-qty-${line.id}`}
					>
						<Input id={`terima-qty-${line.id}`} name="qty" inputmode="decimal" />
					</Field>
					<Button
						type="button"
						variant="outline"
						size="sm"
						class="h-11 w-fit"
						onclick={() => fillRemaining(line)}
					>
						Isi sisa pesanan
					</Button>
					{#if data.locations.length > 0}
						<Field label="Lokasi simpan (opsional)" id={`terima-lokasi-${line.id}`}>
							<Select id={`terima-lokasi-${line.id}`} name="locationId">
								<option value="">Tanpa lokasi</option>
								{#each data.locations as location (location.id)}
									<option value={location.id}>{paths.get(location.id)}</option>
								{/each}
							</Select>
						</Field>
					{/if}
					<Field label="Batch (opsional)" id={`terima-batch-${line.id}`}>
						<Input id={`terima-batch-${line.id}`} name="batch" maxlength={60} />
					</Field>
					<Field label="Kedaluwarsa (opsional)" id={`terima-exp-${line.id}`}>
						<Input id={`terima-exp-${line.id}`} name="expiresOn" type="date" />
					</Field>
				</fieldset>
			{/each}
		{/snippet}
	</ActionSheet>
{/snippet}
