<script lang="ts">
	import { enhance, type SubmitFunction } from '$app/forms';
	import Link2 from '@lucide/svelte/icons/link-2';
	import Plus from '@lucide/svelte/icons/plus';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import { formatDateTime } from '#lib/format.js';
	import type { MarketplaceOverview } from '#lib/server/marketplace/read.js';

	let {
		marketplace,
		products,
		origin,
		timezone
	}: {
		marketplace: MarketplaceOverview;
		products: { id: string; name: string; sku: string | null }[];
		origin: string;
		timezone?: string;
	} = $props();

	const withKey: SubmitFunction = ({ formData }) => {
		formData.set('idempotencyKey', crypto.randomUUID());
	};

	const queueText = (jobs: Record<string, number>) =>
		[
			['menunggu', 'menunggu'],
			['berjalan', 'berjalan'],
			['disimulasikan', 'disimulasikan'],
			['selesai', 'terkirim'],
			['gagal', 'gagal']
		]
			.filter(([key]) => jobs[key])
			.map(([key, label]) => `${jobs[key]} ${label}`)
			.join(' · ') || 'kosong';

	const providerOptions = $derived(marketplace.providers);
	const hasShops = $derived(marketplace.shops.length > 0);
</script>

<div class="flex flex-col gap-3">
	<div class="flex flex-col gap-0.5">
		<span class="font-medium">API resmi Shopee · TikTok Shop (termasuk Tokopedia)</span>
		<span class="text-xs text-muted-foreground">
			Adaptor sudah terpasang dan diuji dengan data tiruan. Belum ada toko yang tersambung langsung:
			butuh pendaftaran partner resmi di tiap marketplace. Sampai itu selesai, toko yang kamu
			petakan berjalan dalam mode simulasi dan tidak mengirim apa pun keluar.
		</span>
	</div>

	{#each providerOptions as provider (provider.provider)}
		<div class="flex flex-col gap-1 rounded-lg border p-3">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<span class="font-medium">{provider.label}</span>
				<div class="flex flex-wrap gap-1.5">
					<span
						class="rounded-full bg-green-100 px-2.5 py-1 text-xs font-medium text-green-800 dark:bg-green-950 dark:text-green-200"
					>
						Adaptor siap
					</span>
					<span class="rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
						{provider.partner === 'butuh pendaftaran partner'
							? 'Butuh pendaftaran partner'
							: 'Kredensial partner terpasang'}
					</span>
				</div>
			</div>
			<span class="text-xs text-muted-foreground">{provider.verification}</span>
			<span class="text-xs break-all text-muted-foreground">
				Alamat webhook: {origin}/api/marketplace/webhook/{provider.provider === 'shopee'
					? 'shopee'
					: 'tiktok_shop'}
			</span>
		</div>
	{/each}

	<Separator />

	<div class="flex flex-wrap items-center justify-between gap-2">
		<span class="font-medium">Toko yang dipetakan</span>
		<div class="flex flex-wrap gap-2">
			<ActionSheet
				label="Petakan toko"
				icon={Plus}
				variant={hasShops ? 'outline' : 'default'}
				title="Petakan toko marketplace"
				description="Toko dicatat dalam mode simulasi. ID toko dipakai untuk mengenali kejadian dari marketplace."
				action="?/mapMarketplaceShop"
				submitLabel="Simpan toko"
			>
				{#snippet fields()}
					<Field label="Marketplace" id="mp-provider">
						<Select
							id="mp-provider"
							name="provider"
							value="shopee"
							class="text-base md:text-sm"
							required
						>
							{#each providerOptions as provider (provider.provider)}
								<option value={provider.provider}>{provider.label}</option>
							{/each}
						</Select>
					</Field>
					<Field
						label="ID toko di marketplace"
						id="mp-shop-id"
						hint="Shopee: shop_id. TikTok Shop: ID toko dari Seller Center."
					>
						<Input
							id="mp-shop-id"
							name="externalShopId"
							maxlength={80}
							required
							class="text-base md:text-sm"
						/>
					</Field>
					<Field label="Nama toko" id="mp-shop-name">
						<Input
							id="mp-shop-name"
							name="name"
							maxlength={120}
							required
							class="text-base md:text-sm"
						/>
					</Field>
				{/snippet}
			</ActionSheet>
			{#if hasShops && products.length > 0}
				<ActionSheet
					label="Petakan item"
					icon={Link2}
					variant="outline"
					title="Petakan item marketplace ke produk"
					description="Dipakai untuk mengirim stok dan harga, dan untuk mengenali pesanan yang SKU-nya tidak sama."
					action="?/mapMarketplaceItem"
					submitLabel="Simpan pemetaan"
				>
					{#snippet fields()}
						<Field label="Toko" id="mp-item-shop">
							<Select
								id="mp-item-shop"
								name="shopId"
								value={marketplace.shops[0].id}
								class="text-base md:text-sm"
								required
							>
								{#each marketplace.shops as shop (shop.id)}
									<option value={shop.id}>{shop.name}</option>
								{/each}
							</Select>
						</Field>
						<Field label="Produk" id="mp-item-product">
							<Select
								id="mp-item-product"
								name="productId"
								value={products[0].id}
								class="text-base md:text-sm"
								required
							>
								{#each products as product (product.id)}
									<option value={product.id}>
										{product.name}{product.sku ? ` (${product.sku})` : ''}
									</option>
								{/each}
							</Select>
						</Field>
						<Field
							label="ID item di marketplace"
							id="mp-item-id"
							hint="Shopee: item_id. TikTok Shop: product_id."
						>
							<Input
								id="mp-item-id"
								name="externalItemId"
								maxlength={80}
								required
								class="text-base md:text-sm"
							/>
						</Field>
						<Field
							label="ID varian (opsional)"
							id="mp-model-id"
							hint="Shopee: model_id. TikTok Shop: sku_id. Kosongkan bila tanpa varian."
						>
							<Input
								id="mp-model-id"
								name="externalModelId"
								maxlength={80}
								class="text-base md:text-sm"
							/>
						</Field>
					{/snippet}
				</ActionSheet>
			{/if}
		</div>
	</div>

	{#if !hasShops}
		<p class="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
			Belum ada toko yang dipetakan. Impor CSV dari Seller Center tetap jalur utama untuk memasukkan
			pesanan.
		</p>
	{/if}

	{#each marketplace.shops as shop (shop.id)}
		<div class="flex flex-col gap-2 rounded-lg border p-3">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<div class="flex flex-col gap-0.5">
					<span class="font-medium">{shop.name}</span>
					<span class="text-xs text-muted-foreground">
						{shop.provider === 'shopee' ? 'Shopee' : 'TikTok Shop'} · ID {shop.externalShopId}
						{#if shop.lastPolledAt}
							· dicek {formatDateTime(shop.lastPolledAt, timezone)}
						{/if}
					</span>
				</div>
				<span class="rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
					{shop.modeLabel}
				</span>
			</div>
			<div class="flex flex-col gap-0.5 text-xs text-muted-foreground">
				<span>Antrean sinkron keluar: {queueText(shop.jobs)}</span>
				<span>
					Kejadian masuk: {shop.events.selesai ?? 0} selesai · {shop.events.menunggu ?? 0} menunggu ·
					{shop.events.butuh_pemetaan ?? 0} butuh pemetaan · {shop.events.gagal ?? 0} gagal
				</span>
			</div>
			<div class="flex flex-wrap items-center gap-3">
				<form
					method="POST"
					action="?/setMarketplaceSync"
					use:enhance={withKey}
					class="flex flex-wrap items-center gap-3"
				>
					<input type="hidden" name="shopId" value={shop.id} />
					<label class="flex items-center gap-1.5 text-xs">
						<input type="checkbox" name="syncStock" value="true" checked={shop.syncStock} />
						Sinkron stok otomatis
					</label>
					<label class="flex items-center gap-1.5 text-xs">
						<input type="checkbox" name="syncPrice" value="true" checked={shop.syncPrice} />
						Sinkron harga
					</label>
					<Button type="submit" variant="outline" size="sm">Simpan</Button>
				</form>
				{#each [['stok', 'Sinkron stok sekarang'], ['harga', 'Sinkron harga sekarang']] as [kind, label] (kind)}
					<form method="POST" action="?/syncMarketplace" use:enhance={withKey}>
						<input type="hidden" name="shopId" value={shop.id} />
						<input type="hidden" name="kind" value={kind} />
						<Button type="submit" variant="outline" size="sm">
							<RefreshCw class="size-3.5" />
							{label}
						</Button>
					</form>
				{/each}
			</div>
		</div>
	{/each}

	{#if marketplace.problems.length > 0}
		<div class="flex flex-col gap-1 rounded-lg border border-dashed p-3 text-xs">
			<span class="font-medium">Perlu perhatian</span>
			{#each marketplace.problems as problem (problem.id)}
				<span class="text-muted-foreground">
					Pesanan {problem.externalOrderId ?? '-'}:
					{problem.status === 'butuh_pemetaan' ? 'butuh pemetaan' : 'gagal'}
					{problem.error ? `(${problem.error})` : ''}
				</span>
			{/each}
		</div>
	{/if}
</div>
