<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import ActionForm from '#lib/components/forms/ActionForm.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import PosterFields from '#lib/components/studio/PosterFields.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import { posterTemplates } from '#lib/studio/templates.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let templateKey = $state(posterTemplates[0].key);
	const template = $derived(
		posterTemplates.find((t) => t.key === templateKey) ?? posterTemplates[0]
	);
	const back = () => goto(resolve('/(app)/studio'));
	const saved = () => goto(resolve('/(app)/studio'), { state: { dibuat: true } });
</script>

<svelte:head><title>Poster baru · Nacel</title></svelte:head>

<div class="mx-auto flex w-full max-w-xl flex-col gap-4 p-4 md:p-8">
	<header class="flex flex-col gap-1">
		<h1 class="text-2xl font-semibold tracking-tight">Poster baru</h1>
		<p class="text-sm text-muted-foreground">
			Nacel membuat poster dari template dan merendernya. Tidak ada yang diposting ke medsos.
		</p>
	</header>

	{#if data.products.length === 0}
		<p class="rounded-lg border bg-muted px-4 py-3 text-sm" role="status">
			Belum ada produk dengan harga jual. Isi harga jual produk di
			<a class="underline underline-offset-4" href={resolve('/(app)/stok')}>menu Stok</a>
			dulu.
		</p>
	{:else}
		<ActionForm
			action="?/buat"
			submitLabel="Buat poster"
			oncancel={back}
			onsuccess={saved}
			class="flex flex-col gap-4 [&_input]:h-11 [&_select]:h-11"
		>
			{#snippet fields()}
				<input type="hidden" name="templateKey" value={templateKey} />
				<Field label="Template" id="template" hint={template.description}>
					<Select id="template" bind:value={templateKey}>
						{#each posterTemplates as option (option.key)}
							<option value={option.key}>{option.name}</option>
						{/each}
					</Select>
				</Field>
				<Field label="Nama poster" id="nama-poster">
					<Input id="nama-poster" name="title" required maxlength={120} />
				</Field>
				<PosterFields {template} products={data.products} />
			{/snippet}
		</ActionForm>
	{/if}
</div>
