<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import Link2 from '@lucide/svelte/icons/link-2';
	import Plus from '@lucide/svelte/icons/plus';
	import Search from '@lucide/svelte/icons/search';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { salesChannelLabels, salesChannels } from '#lib/sales/orders.js';
	import HoverGlide from '#lib/components/HoverGlide.svelte';
	import { HoverHighlight } from '#lib/hover-highlight.svelte.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const rowGlide = new HoverHighlight();

	let search = $state('');
	let channelFilter = $state('semua');

	$effect(() => {
		search = data.query;
		channelFilter = data.channel;
	});

	const hasActiveFilters = $derived(data.query !== '' || data.channel !== 'semua');

	function applyFilters(next: { q?: string; kanal?: string } = {}) {
		const q = (next.q ?? search).trim();
		const kanal = next.kanal ?? channelFilter;
		const params = new SvelteURLSearchParams();
		if (q) params.set('q', q);
		if (kanal && kanal !== 'semua') params.set('kanal', kanal);
		const qs = params.toString();
		return goto(
			qs ? resolve(`/(app)/penjualan/identitas?${qs}`) : resolve('/(app)/penjualan/identitas'),
			{ reset: false }
		);
	}

	function onSearchSubmit(event: SubmitEvent) {
		event.preventDefault();
		void applyFilters();
	}
</script>

<ModulePage
	done={form?.done}
	title="Identitas kanal"
	description="Tautkan username kanal yang lengkap (tanpa tanda bintang) ke kontak pelanggan."
	emptyTitle="Belum ada identitas kanal"
	emptyDescription="Tautkan username Shopee, Tokopedia, atau TikTok Shop yang lengkap (tanpa tanda bintang) agar impor pesanan berikutnya otomatis tertaut ke kontak."
	icon={Link2}
	hasData={data.identities.length > 0 || hasActiveFilters}
>
	{#snippet actions()}
		{@render linkAction()}
	{/snippet}
	{#snippet emptyAction()}
		{@render linkAction()}
	{/snippet}

	<form
		method="GET"
		class="flex flex-col gap-2 md:flex-row"
		role="search"
		onsubmit={onSearchSubmit}
	>
		<div class="flex flex-1 gap-2">
			<Input
				name="q"
				type="search"
				maxlength={80}
				class="h-11 text-base md:text-sm"
				placeholder="Cari handle atau kontak..."
				aria-label="Cari identitas kanal"
				bind:value={search}
			/>
			<Button type="submit" variant="outline" class="h-11 shrink-0">
				<Search class="size-4" />
				Cari
			</Button>
		</div>
		<Select
			id="identitas-filter-kanal"
			name="kanal"
			class="h-11 text-base md:w-48 md:text-sm"
			aria-label="Saring kanal"
			bind:value={channelFilter}
			onchange={() => void applyFilters({ kanal: channelFilter })}
		>
			<option value="semua">Semua kanal</option>
			{#each salesChannels as channel (channel)}
				<option value={channel}>{salesChannelLabels[channel]}</option>
			{/each}
		</Select>
	</form>

	{#if data.identities.length === 0}
		<p class="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
			Tidak ada identitas kanal pada saringan ini.
		</p>
	{:else}
		<div class="relative hidden overflow-x-auto rounded-xl border bg-card md:block">
			<HoverGlide highlight={rowGlide} class="bg-row-hover" />
			<table class="relative w-full text-left text-sm">
				<thead class="border-b bg-muted/40 text-xs text-muted-foreground">
					<tr>
						<th class="px-4 py-3 font-medium">Kanal</th>
						<th class="px-4 py-3 font-medium">Handle</th>
						<th class="px-4 py-3 font-medium">Kontak</th>
						<th class="px-4 py-3 text-right font-medium">Aksi</th>
					</tr>
				</thead>
				<tbody class="divide-y" data-glide onmouseleave={rowGlide.hide} onfocusout={rowGlide.hide}>
					{#each data.identities as item (item.id)}
						<tr onmouseenter={rowGlide.move} onfocusin={rowGlide.move}>
							<td class="px-4 py-3">{salesChannelLabels[item.channel]}</td>
							<td class="px-4 py-3 font-medium">@{item.handle}</td>
							<td class="px-4 py-3">
								{item.contactName}{#if item.contactArchivedAt}
									<span class="ml-1 text-xs text-muted-foreground">(Diarsipkan)</span>
								{/if}
							</td>
							<td class="px-4 py-3 text-right">
								{@render unlinkSheet(item)}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>

		<ul class="flex flex-col divide-y rounded-xl border bg-card md:hidden">
			{#each data.identities as item (item.id)}
				<li class="flex flex-col gap-2 px-4 py-3">
					<div class="flex items-center justify-between gap-2">
						<span class="min-w-0 truncate font-medium">@{item.handle}</span>
						<span class="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium">
							{salesChannelLabels[item.channel]}
						</span>
					</div>
					<div class="flex items-center justify-between gap-2">
						<span class="min-w-0 truncate text-xs text-muted-foreground">
							{item.contactName}{#if item.contactArchivedAt}
								· Diarsipkan{/if}
						</span>
						{@render unlinkSheet(item)}
					</div>
				</li>
			{/each}
		</ul>
	{/if}
</ModulePage>

{#snippet unlinkSheet(item: PageProps['data']['identities'][number])}
	<ActionSheet
		label="Lepas tautan"
		title={`Lepas @${item.handle}`}
		description={`Identitas ${salesChannelLabels[item.channel]} ini tidak lagi menautkan impor ke ${item.contactName}.`}
		action="?/unlink"
		submitLabel="Lepas tautan"
		variant="outline"
	>
		{#snippet fields()}
			<input type="hidden" name="identityId" value={item.id} />
			<p class="text-sm">
				Yakin ingin melepas tautan <strong>@{item.handle}</strong> dari {item.contactName}?
			</p>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet linkAction()}
	<ActionSheet
		label="Tautkan identitas"
		icon={Plus}
		title="Tautkan identitas kanal"
		description="Handle tersensor (* atau xxx) ditolak otomatis."
		action="?/link"
		submitLabel="Simpan tautan"
	>
		{#snippet fields()}
			{#if data.contacts.length === 0}
				<p class="rounded-lg border bg-muted px-3 py-2 text-sm" role="status">
					Belum ada kontak aktif.
					<a class="underline underline-offset-4" href={resolve('/(app)/crm')}>
						Tambah kontak di CRM
					</a>
					lebih dulu.
				</p>
			{:else}
				<Field label="Kontak aktif" id="id-kontak">
					<Select id="id-kontak" name="contactId" required class="h-11 text-base md:text-sm">
						<option value="">Pilih kontak</option>
						{#each data.contacts as contact (contact.id)}
							<option value={contact.id}>{contact.name}</option>
						{/each}
					</Select>
				</Field>
				<Field label="Kanal" id="id-kanal">
					<Select id="id-kanal" name="channel" required class="h-11 text-base md:text-sm">
						{#each salesChannels as channel (channel)}
							<option value={channel}>{salesChannelLabels[channel]}</option>
						{/each}
					</Select>
				</Field>
				<Field label="Handle / username" id="id-handle" hint="Contoh: budi.santoso_01">
					<Input
						id="id-handle"
						name="handle"
						maxlength={120}
						required
						placeholder="Username tanpa sensor"
						class="h-11 text-base md:text-sm"
					/>
				</Field>
			{/if}
		{/snippet}
	</ActionSheet>
{/snippet}
