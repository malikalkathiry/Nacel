<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import Plus from '@lucide/svelte/icons/plus';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import ActionForm from '#lib/components/forms/ActionForm.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { channelKindLabels, channelKinds, personChannelKinds } from '#lib/contact-channels.js';
	import { formatRupiah } from '#lib/format.js';
	import { salesChannelLabels, salesChannels } from '#lib/sales/orders.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	type Row = { key: number; productId: string; qty: string; price: string };
	let nextKey = 1;
	let channel = $state('whatsapp');
	let contactId = $state('');
	let buyerName = $state('');
	let buyerPhone = $state('');
	let buyerHandle = $state('');
	let buyerHandleKind = $state('');
	let rows = $state<Row[]>([{ key: 0, productId: '', qty: '1', price: '' }]);

	const subtotal = (row: Row) =>
		Math.round(Number(row.qty.replace(',', '.') || 0) * Number(row.price.replace(/\D/g, '') || 0));
	const total = $derived(rows.reduce((sum, row) => sum + subtotal(row), 0));
	const unitOf = (productId: string) => data.products.find((p) => p.id === productId)?.unit ?? '';

	const prefillProduct = (row: Row) => {
		const product = data.products.find((p) => p.id === row.productId);
		if (product?.sellPriceIdr != null && !row.price) row.price = String(product.sellPriceIdr);
	};

	const prefillContact = () => {
		const contact = data.contacts.find((c) => c.id === contactId);
		if (!contact) return;
		if (!buyerName) buyerName = contact.name;
		const verified = contact.channels.filter((item) => item.verified);
		const phone =
			verified.find((item) => item.kind === 'whatsapp' && item.primary) ??
			verified.find((item) => item.kind === 'telepon');
		if (!buyerPhone) buyerPhone = phone?.value ?? contact.phoneE164 ?? '';
		const handle =
			verified.find((item) => item.kind === channel) ??
			verified.find(
				(item) =>
					personChannelKinds.includes(item.kind as never) &&
					!['whatsapp', 'telepon', 'email'].includes(item.kind)
			);
		if (!buyerHandle && handle) {
			buyerHandle = handle.value;
			buyerHandleKind = handle.kind === channel ? '' : handle.kind;
		}
	};

	const back = () => goto(resolve('/(app)/penjualan'));
	const saved = () => goto(resolve('/(app)/penjualan'), { state: { dibuat: true } });
</script>

<svelte:head><title>Buat pesanan · Nacel</title></svelte:head>

<div class="mx-auto flex w-full max-w-3xl flex-col gap-4 p-4 md:p-8">
	<a
		href={resolve('/(app)/penjualan')}
		class="inline-flex h-11 w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
	>
		<ArrowLeft class="size-4" /> Kembali ke Pesanan
	</a>
	<header class="flex flex-col gap-1">
		<h1 class="text-2xl font-semibold tracking-tight">Buat pesanan</h1>
		<p class="text-sm text-muted-foreground">
			Pesanan baru berstatus Menunggu. Stok belum dipotong sampai barang dikirim.
		</p>
	</header>

	{#if data.products.length === 0}
		<p class="rounded-lg border bg-muted px-4 py-3 text-sm" role="status">
			Tambahkan setidaknya satu produk lebih dulu di
			<a class="underline underline-offset-4" href={resolve('/(app)/stok')}>Stok & pembelian</a>.
		</p>
	{:else}
		<ActionForm
			action="?/create"
			submitLabel="Simpan pesanan"
			oncancel={back}
			onsuccess={saved}
			class="flex flex-col gap-4 [&_[data-slot=select]]:h-11 [&_[data-slot=select]]:text-base md:[&_[data-slot=select]]:text-sm [&_input]:h-11 [&_input]:text-base md:[&_input]:text-sm"
		>
			{#snippet fields()}
				<div class="grid gap-3 md:grid-cols-2">
					<Field label="Kanal" id="so-kanal">
						<Select id="so-kanal" name="channel" required bind:value={channel}>
							{#each salesChannels as item (item)}
								<option value={item}>{salesChannelLabels[item]}</option>
							{/each}
						</Select>
					</Field>
					<Field label="Ref. kanal (opsional)" id="so-ref">
						<Input
							id="so-ref"
							name="externalRef"
							maxlength={120}
							placeholder="No. pesanan marketplace"
						/>
					</Field>
				</div>

				{#if data.contacts.length > 0}
					<Field label="Kontak terdaftar (opsional)" id="so-kontak">
						<Select
							id="so-kontak"
							name="contactId"
							bind:value={contactId}
							onchange={() => queueMicrotask(prefillContact)}
						>
							<option value="">Tanpa tautan kontak</option>
							{#each data.contacts as contact (contact.id)}
								<option value={contact.id}>{contact.name}</option>
							{/each}
						</Select>
					</Field>
				{/if}

				<div class="grid gap-3 md:grid-cols-2">
					<Field label="Nama pembeli" id="so-pembeli">
						<Input
							id="so-pembeli"
							name="buyerName"
							maxlength={120}
							required={!contactId}
							bind:value={buyerName}
						/>
					</Field>
					<Field label="Nomor HP pembeli (opsional)" id="so-telp">
						<Input
							id="so-telp"
							name="buyerPhone"
							type="tel"
							maxlength={32}
							bind:value={buyerPhone}
						/>
					</Field>
					<Field label="Jenis akun pembeli" id="so-jenis-handle">
						<Select id="so-jenis-handle" name="buyerHandleKind" bind:value={buyerHandleKind}>
							<option value="">Sama dengan kanal ({salesChannelLabels[channel as never]})</option>
							{#each channelKinds as kind (kind)}
								<option value={kind}>{channelKindLabels[kind]}</option>
							{/each}
						</Select>
					</Field>
					<Field label="Akun pembeli (opsional)" id="so-handle" hint="Nama pengguna di kanal itu.">
						<Input id="so-handle" name="buyerHandle" maxlength={120} bind:value={buyerHandle} />
					</Field>
				</div>

				<div class="grid gap-3 md:grid-cols-2">
					<Field label="Tanggal pesanan (opsional)" id="so-tanggal">
						<Input id="so-tanggal" name="orderedOn" type="date" />
					</Field>
					<Field label="Tanggal target kirim (opsional)" id="so-target">
						<Input id="so-target" name="targetOn" type="date" />
					</Field>
				</div>

				<fieldset class="flex flex-col gap-3">
					<legend class="mb-1 text-sm font-medium">Daftar barang</legend>
					{#each rows as row, index (row.key)}
						<div
							class="grid grid-cols-2 gap-2 rounded-lg border p-3 md:grid-cols-[2fr_1fr_1fr_auto]"
						>
							<div class="col-span-2 md:col-span-1">
								<Field label="Produk" id={`so-produk-${row.key}`}>
									<Select
										id={`so-produk-${row.key}`}
										name="productId"
										bind:value={row.productId}
										onchange={() => queueMicrotask(() => prefillProduct(row))}
										required
									>
										<option value="">Pilih produk</option>
										{#each data.products as product (product.id)}
											<option value={product.id}>{product.name}</option>
										{/each}
									</Select>
								</Field>
							</div>
							<Field label={`Jumlah ${unitOf(row.productId)}`.trim()} id={`so-qty-${row.key}`}>
								<Input
									id={`so-qty-${row.key}`}
									name="qty"
									inputmode="decimal"
									required
									bind:value={row.qty}
								/>
							</Field>
							<Field label="Harga satuan (Rp)" id={`so-harga-${row.key}`}>
								<Input
									id={`so-harga-${row.key}`}
									name="unitPriceIdr"
									inputmode="numeric"
									required
									bind:value={row.price}
								/>
							</Field>
							<div
								class="col-span-2 flex items-center justify-between gap-2 md:col-span-1 md:flex-col md:items-end md:justify-end"
							>
								<span class="text-sm tabular-nums">{formatRupiah(subtotal(row))}</span>
								<Button
									type="button"
									variant="ghost"
									class="size-11"
									aria-label={`Hapus baris ${index + 1}`}
									disabled={rows.length === 1}
									onclick={() => (rows = rows.filter((item) => item.key !== row.key))}
								>
									<Trash2 class="size-4" />
								</Button>
							</div>
						</div>
					{/each}
					<Button
						type="button"
						variant="outline"
						class="h-11 self-start"
						onclick={() => rows.push({ key: nextKey++, productId: '', qty: '1', price: '' })}
					>
						<Plus class="size-4" />
						Tambah baris
					</Button>
				</fieldset>

				<Field label="Catatan (opsional)" id="so-catatan">
					<Textarea id="so-catatan" name="note" maxlength={500} rows={2} />
				</Field>
				<p class="text-right text-sm font-medium tabular-nums">
					Total: {formatRupiah(total)}
				</p>
			{/snippet}
		</ActionForm>
	{/if}
</div>
