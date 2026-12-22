<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import ActionForm from '#lib/components/forms/ActionForm.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import PosterFields from '#lib/components/studio/PosterFields.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { STUDIO_LIMITS, STUDIO_PALETTES } from '#lib/studio/scene.js';
	import { posterTemplates } from '#lib/studio/templates.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const presets = [
		{ key: 'feed', label: 'Feed Instagram (1080×1350)', width: 1080, height: 1350 },
		{ key: 'story', label: 'Story (1080×1920)', width: 1080, height: 1920 },
		{ key: 'square', label: 'Persegi (1080×1080)', width: 1080, height: 1080 },
		{ key: 'custom', label: 'Ukuran kustom (512–2160 px)', width: 1080, height: 1350 }
	] as const;

	let presetKey = $state<string>('feed');
	let width = $state(1080);
	let height = $state(1350);
	let starterKey = $state<'canvas-v1' | 'promo-feed' | 'promo-story'>('canvas-v1');
	let backgroundColor = $state<string>('#F6F1E7');

	let legacyTemplateKey = $state(posterTemplates[0].key);
	const legacyTemplate = $derived(
		posterTemplates.find((t) => t.key === legacyTemplateKey) ?? posterTemplates[0]
	);

	function choosePreset(key: string) {
		presetKey = key;
		const matched = presets.find((p) => p.key === key);
		if (matched && key !== 'custom') {
			width = matched.width;
			height = matched.height;
		}
	}

	const back = () => goto(resolve('/(app)/studio'));
	const savedLegacy = () => goto(resolve('/(app)/studio'), { state: { dibuat: true } });
</script>

<svelte:head><title>Poster baru · Nacel</title></svelte:head>

<div class="mx-auto flex w-full max-w-2xl flex-col gap-6 p-4 md:p-8">
	<header class="flex flex-col gap-1">
		<h1 class="text-2xl font-semibold tracking-tight">Buat kanvas poster</h1>
		<p class="text-sm text-muted-foreground">
			Susun desain bebas di kanvas Studio. Produk berharga jual tidak wajib ada sebelum membuat
			poster.
		</p>
	</header>

	<ActionForm
		action="?/buatKanvas"
		submitLabel="Buka editor kanvas"
		oncancel={back}
		onsuccess={() => undefined}
		class="flex flex-col gap-4 rounded-xl border bg-card p-4 [&_[data-slot=select]]:h-11 [&_input]:h-11"
	>
		{#snippet fields()}
			<Field label="Nama poster" id="canvas-title">
				<Input
					id="canvas-title"
					name="title"
					required
					maxlength={120}
					placeholder="Misalnya: Promo Akhir Pekan"
				/>
			</Field>

			<div class="grid gap-4 sm:grid-cols-2">
				<Field label="Titik awal" id="starter-key">
					<Select id="starter-key" name="templateKey" bind:value={starterKey}>
						<option value="canvas-v1">Kanvas kosong</option>
						<option value="promo-feed">Susunan awal Promo Feed</option>
						<option value="promo-story">Susunan awal Promo Story</option>
					</Select>
				</Field>

				<Field label="Ukuran kanvas" id="canvas-preset">
					<Select
						id="canvas-preset"
						value={presetKey}
						onchange={(e: Event) => choosePreset((e.currentTarget as HTMLSelectElement).value)}
					>
						{#each presets as item (item.key)}
							<option value={item.key}>{item.label}</option>
						{/each}
					</Select>
				</Field>
			</div>

			<div class="grid gap-4 sm:grid-cols-2">
				<Field label="Lebar (px)" id="canvas-width">
					<Input
						id="canvas-width"
						name="width"
						type="number"
						min={STUDIO_LIMITS.minWidth}
						max={STUDIO_LIMITS.maxWidth}
						bind:value={width}
						oninput={() => {
							presetKey = 'custom';
						}}
						required
					/>
				</Field>
				<Field label="Tinggi (px)" id="canvas-height">
					<Input
						id="canvas-height"
						name="height"
						type="number"
						min={STUDIO_LIMITS.minHeight}
						max={STUDIO_LIMITS.maxHeight}
						bind:value={height}
						oninput={() => {
							presetKey = 'custom';
						}}
						required
					/>
				</Field>
			</div>

			<Field label="Warna latar awal" id="canvas-bg">
				<div class="flex flex-wrap items-center gap-2">
					<input type="hidden" name="backgroundColor" value={backgroundColor} />
					<Input
						id="canvas-bg"
						type="color"
						bind:value={backgroundColor}
						class="w-16 cursor-pointer p-1"
					/>
					<span class="font-mono text-xs text-muted-foreground">{backgroundColor}</span>
					<div class="flex flex-wrap gap-1.5">
						{#each STUDIO_PALETTES as palette (palette.key)}
							<Button
								type="button"
								variant="outline"
								size="sm"
								class="h-8 gap-1.5 px-2 text-xs"
								onclick={() => {
									backgroundColor = palette.colors[0];
								}}
							>
								<span
									class="inline-block size-3 rounded-full border"
									style:background-color={palette.colors[0]}
								></span>
								{palette.label}
							</Button>
						{/each}
					</div>
				</div>
			</Field>
		{/snippet}
	</ActionForm>

	<section id="unggah" class="flex scroll-mt-4 flex-col gap-3 rounded-xl border bg-card p-4">
		<div class="flex flex-col gap-1">
			<h2 class="text-base font-medium">Unggah poster jadi</h2>
			<p class="text-sm text-muted-foreground">
				Sudah membuat poster sendiri di aplikasi lain? Unggah gambarnya ke Studio, lalu setujui
				supaya bisa dipakai di Medsos.
			</p>
		</div>
		<ActionForm
			action="?/unggah"
			submitLabel="Unggah poster"
			oncancel={back}
			onsuccess={() => undefined}
			class="flex flex-col gap-4 [&_input]:h-11"
		>
			{#snippet fields()}
				<Field label="Nama poster" id="upload-title">
					<Input
						id="upload-title"
						name="title"
						required
						maxlength={120}
						placeholder="Misalnya: Promo Lebaran"
					/>
				</Field>
				<Field
					label="Gambar poster"
					id="upload-file"
					hint="PNG, JPG, atau WebP, paling besar 2 MB."
				>
					<Input
						id="upload-file"
						name="poster"
						type="file"
						accept="image/png,image/jpeg,image/webp"
						required
						class="cursor-pointer py-2"
					/>
				</Field>
			{/snippet}
		</ActionForm>
	</section>

	{#if data.products.length > 0}
		<details class="rounded-xl border bg-card p-4">
			<summary class="cursor-pointer text-sm font-medium">
				Atau buat poster cepat dari template harga (jalur lama)
			</summary>
			<div class="mt-4">
				<ActionForm
					action="?/buat"
					submitLabel="Buat poster template"
					oncancel={back}
					onsuccess={savedLegacy}
					class="flex flex-col gap-4 [&_[data-slot=select]]:h-11 [&_input]:h-11"
				>
					{#snippet fields()}
						<input type="hidden" name="templateKey" value={legacyTemplateKey} />
						<Field label="Template" id="template" hint={legacyTemplate.description}>
							<Select id="template" bind:value={legacyTemplateKey}>
								{#each posterTemplates as option (option.key)}
									<option value={option.key}>{option.name}</option>
								{/each}
							</Select>
						</Field>
						<Field label="Nama poster" id="nama-poster">
							<Input id="nama-poster" name="title" required maxlength={120} />
						</Field>
						<PosterFields template={legacyTemplate} products={data.products} />
					{/snippet}
				</ActionForm>
			</div>
		</details>
	{/if}
</div>
