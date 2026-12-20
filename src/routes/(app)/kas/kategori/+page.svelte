<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import Archive from '@lucide/svelte/icons/archive';
	import Plus from '@lucide/svelte/icons/plus';
	import Tags from '@lucide/svelte/icons/tags';
	import { cashCategoryKindLabels, cashCategoryKinds } from '#lib/cash/ledger.js';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	function setKind(jenis: string) {
		const params = new SvelteURLSearchParams();
		if (jenis !== 'semua') params.set('jenis', jenis);
		const qs = params.toString();
		return goto(qs ? resolve(`/(app)/kas/kategori?${qs}`) : resolve('/(app)/kas/kategori'));
	}
</script>

<ModulePage
	title="Kategori kas"
	description="Kelompok pemasukan dan pengeluaran untuk pencatatan kas."
	emptyTitle="Belum ada kategori"
	emptyDescription="Tambahkan kategori pemasukan dan pengeluaran agar transaksi kas lebih rapi."
	icon={Tags}
	hasData={data.categories.length > 0 || data.kind !== 'semua'}
>
	{#snippet actions()}
		{@render addCategory()}
	{/snippet}
	{#snippet emptyAction()}
		{@render addCategory()}
	{/snippet}

	<SavedNotice done={form?.done} />

	<div class="flex flex-wrap gap-2" role="group" aria-label="Saring jenis kategori">
		<Button
			type="button"
			variant={data.kind === 'semua' ? 'default' : 'outline'}
			class="h-11"
			aria-pressed={data.kind === 'semua'}
			onclick={() => void setKind('semua')}
		>
			Semua
		</Button>
		{#each cashCategoryKinds as kind (kind)}
			<Button
				type="button"
				variant={data.kind === kind ? 'default' : 'outline'}
				class="h-11"
				aria-pressed={data.kind === kind}
				onclick={() => void setKind(kind)}
			>
				{cashCategoryKindLabels[kind]}
			</Button>
		{/each}
	</div>

	{#if data.categories.length === 0}
		<p class="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
			Tidak ada kategori pada saringan ini.
		</p>
	{:else}
		<div class="hidden overflow-x-auto rounded-xl border bg-card md:block">
			<table class="w-full text-left text-sm">
				<thead class="border-b bg-muted/40 text-xs text-muted-foreground">
					<tr>
						<th class="px-4 py-3 font-medium">Nama kategori</th>
						<th class="px-4 py-3 font-medium">Jenis</th>
						<th class="px-4 py-3 font-medium">Status</th>
						<th class="px-4 py-3 text-right font-medium">Aksi</th>
					</tr>
				</thead>
				<tbody class="divide-y">
					{#each data.categories as cat (cat.id)}
						<tr>
							<td class="px-4 py-3 font-medium">{cat.name}</td>
							<td class="px-4 py-3">{cashCategoryKindLabels[cat.kind]}</td>
							<td class="px-4 py-3">
								<span
									class="inline-flex rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-800 dark:bg-green-950 dark:text-green-200"
								>
									Aktif
								</span>
							</td>
							<td class="px-4 py-3 text-right">
								{@render archiveCategory(cat)}
							</td>
						</tr>
					{/each}
				</tbody>
			</table>
		</div>

		<ul class="flex flex-col divide-y rounded-xl border bg-card md:hidden">
			{#each data.categories as cat (cat.id)}
				<li class="flex items-center justify-between gap-3 px-4 py-3">
					<div class="min-w-0">
						<p class="font-medium">{cat.name}</p>
						<p class="text-xs text-muted-foreground">{cashCategoryKindLabels[cat.kind]} · Aktif</p>
					</div>
					{@render archiveCategory(cat)}
				</li>
			{/each}
		</ul>
	{/if}
</ModulePage>

{#snippet addCategory()}
	<ActionSheet
		label="Tambah kategori"
		icon={Plus}
		title="Tambah kategori kas"
		description="Buat kelompok untuk uang masuk atau uang keluar."
		action="?/createCategory"
		submitLabel="Simpan kategori"
	>
		{#snippet fields()}
			<Field label="Nama kategori" id="cat-name">
				<Input
					id="cat-name"
					name="name"
					maxlength={60}
					required
					class="text-base md:text-sm"
					placeholder="Mis. Penjualan tunai atau Listrik & air"
				/>
			</Field>
			<Field label="Jenis" id="cat-kind">
				<Select id="cat-kind" name="kind" class="text-base md:text-sm" required>
					{#each cashCategoryKinds as kind (kind)}
						<option value={kind}>{cashCategoryKindLabels[kind]}</option>
					{/each}
				</Select>
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet archiveCategory(cat: PageProps['data']['categories'][number])}
	<ActionSheet
		label="Arsipkan"
		icon={Archive}
		variant="ghost"
		size="sm"
		title="Arsipkan kategori"
		description="Kategori {cat.name} disembunyikan dari pilihan baru."
		action="?/archiveCategory"
		submitLabel="Arsipkan"
	>
		{#snippet fields()}
			<input type="hidden" name="categoryId" value={cat.id} />
			<p class="text-sm text-muted-foreground">
				Transaksi lama yang sudah memakai kategori ini tetap tidak berubah.
			</p>
		{/snippet}
	</ActionSheet>
{/snippet}
