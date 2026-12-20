<script lang="ts">
	import ArrowDown from '@lucide/svelte/icons/arrow-down';
	import ArrowUp from '@lucide/svelte/icons/arrow-up';
	import Copy from '@lucide/svelte/icons/copy';
	import Eye from '@lucide/svelte/icons/eye';
	import EyeOff from '@lucide/svelte/icons/eye-off';
	import Lock from '@lucide/svelte/icons/lock';
	import LockOpen from '@lucide/svelte/icons/lock-open';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { formatRupiah } from '#lib/format.js';
	import {
		STUDIO_FONT_NAMES,
		STUDIO_LIMITS,
		STUDIO_PALETTES,
		STUDIO_SHAPE_TYPES,
		type StudioLayer,
		type StudioScene,
		type StudioShapeType
	} from '#lib/studio/scene.js';

	const shapeLabels: Record<StudioShapeType, string> = {
		rect: 'Kotak',
		ellipse: 'Lingkaran',
		line: 'Garis',
		polygon: 'Segi banyak',
		badge_promo: 'Badge Promo',
		badge_diskon: 'Badge Diskon',
		badge_baru: 'Badge Baru',
		badge_halal: 'Badge Halal',
		arrow_right: 'Panah kanan',
		star: 'Bintang',
		price_box: 'Kotak harga'
	};

	let {
		scene,
		selectedLayer,
		selectedId,
		products,
		onSelect,
		onUpdateLayer,
		onLiveText,
		onFinishText,
		onSetBackground,
		onMoveLayer,
		onDuplicateLayer,
		onDeleteLayer
	}: {
		scene: StudioScene;
		selectedLayer: StudioLayer | null;
		selectedId: string | null;
		products: { id: string; name: string; sellPriceIdr: number | null }[];
		onSelect: (id: string | null) => void;
		onUpdateLayer: (id: string, patch: Partial<StudioLayer>) => void;
		onLiveText: (id: string, field: 'text' | 'label', value: string) => void;
		onFinishText: (id: string, field: 'text' | 'label') => void;
		onSetBackground: (color: string) => void;
		onMoveLayer: (id: string, delta: -1 | 1) => void;
		onDuplicateLayer: (id: string) => void;
		onDeleteLayer: (id: string) => void;
	} = $props();

	function layerTitle(layer: StudioLayer, index: number) {
		if (layer.name) return layer.name;
		if (layer.type === 'text') return layer.text.slice(0, 24) || `Teks ${index + 1}`;
		if (layer.type === 'image') return `Gambar ${index + 1}`;
		const base = shapeLabels[layer.shape] ?? `Bentuk ${index + 1}`;
		return layer.label ? `${base}: ${layer.label.slice(0, 14)}` : base;
	}

	function num(value: string, fallback: number, min: number, max: number) {
		const parsed = Number(value);
		if (!Number.isFinite(parsed)) return fallback;
		return Math.min(max, Math.max(min, parsed));
	}

	function inputValue(e: Event) {
		return (e.currentTarget as HTMLInputElement).value;
	}

	function selectValue(e: Event) {
		return (e.currentTarget as HTMLSelectElement).value;
	}

	function textValue(e: Event) {
		return (e.currentTarget as HTMLTextAreaElement).value;
	}
</script>

<aside class="flex flex-col gap-4 rounded-xl border bg-card p-3">
	{#if selectedLayer}
		<div class="flex items-center justify-between border-b pb-2">
			<h2 class="text-sm font-medium">
				{selectedLayer.type === 'text'
					? 'Properti teks'
					: selectedLayer.type === 'image'
						? 'Properti gambar'
						: 'Properti bentuk'}
			</h2>
			<Button
				type="button"
				variant="ghost"
				size="sm"
				class="h-8 text-xs"
				onclick={() => onSelect(null)}
			>
				Latar
			</Button>
		</div>

		<div class="grid grid-cols-2 gap-2">
			<Field label="X" id="prop-x">
				<Input
					id="prop-x"
					type="number"
					value={Math.round(selectedLayer.x)}
					onchange={(e: Event) =>
						onUpdateLayer(selectedLayer.id, {
							x: num(inputValue(e), selectedLayer.x, STUDIO_LIMITS.minCoord, STUDIO_LIMITS.maxCoord)
						})}
				/>
			</Field>
			<Field label="Y" id="prop-y">
				<Input
					id="prop-y"
					type="number"
					value={Math.round(selectedLayer.y)}
					onchange={(e: Event) =>
						onUpdateLayer(selectedLayer.id, {
							y: num(inputValue(e), selectedLayer.y, STUDIO_LIMITS.minCoord, STUDIO_LIMITS.maxCoord)
						})}
				/>
			</Field>
			<Field label="Lebar (L)" id="prop-w">
				<Input
					id="prop-w"
					type="number"
					value={Math.round(selectedLayer.width)}
					onchange={(e: Event) =>
						onUpdateLayer(selectedLayer.id, {
							width: num(
								inputValue(e),
								selectedLayer.width,
								STUDIO_LIMITS.minLayerSize,
								STUDIO_LIMITS.maxLayerSize
							)
						})}
				/>
			</Field>
			<Field label="Tinggi (T)" id="prop-h">
				<Input
					id="prop-h"
					type="number"
					value={Math.round(selectedLayer.height)}
					onchange={(e: Event) =>
						onUpdateLayer(selectedLayer.id, {
							height: num(
								inputValue(e),
								selectedLayer.height,
								STUDIO_LIMITS.minLayerSize,
								STUDIO_LIMITS.maxLayerSize
							)
						})}
				/>
			</Field>
			<Field label="Rotasi" id="prop-rot">
				<Input
					id="prop-rot"
					type="number"
					min={-360}
					max={360}
					value={Math.round(selectedLayer.rotation)}
					onchange={(e: Event) =>
						onUpdateLayer(selectedLayer.id, {
							rotation: num(inputValue(e), selectedLayer.rotation, -360, 360)
						})}
				/>
			</Field>
			<Field label="Opasitas" id="prop-op">
				<Input
					id="prop-op"
					type="number"
					step="0.05"
					min={0}
					max={1}
					value={selectedLayer.opacity}
					onchange={(e: Event) =>
						onUpdateLayer(selectedLayer.id, {
							opacity: num(inputValue(e), selectedLayer.opacity, 0, 1)
						})}
				/>
			</Field>
		</div>

		{#if selectedLayer.type === 'text'}
			<Field
				label="Isi teks"
				id="prop-text"
				hint="Ketik langsung agar tampil di kanvas; bila dibiarkan kosong saat keluar, teks sebelumnya dikembalikan."
			>
				<Textarea
					id="prop-text"
					rows={3}
					maxlength={STUDIO_LIMITS.maxTextLength}
					value={selectedLayer.text}
					oninput={(e: Event) => onLiveText(selectedLayer.id, 'text', textValue(e))}
					onblur={() => onFinishText(selectedLayer.id, 'text')}
				/>
			</Field>

			<Field label="Huruf" id="prop-font">
				<Select
					id="prop-font"
					value={selectedLayer.fontFamily}
					onchange={(e: Event) =>
						onUpdateLayer(selectedLayer.id, {
							fontFamily: selectValue(e) as (typeof STUDIO_FONT_NAMES)[number]
						})}
				>
					{#each STUDIO_FONT_NAMES as font (font)}
						<option value={font}>{font}</option>
					{/each}
				</Select>
			</Field>

			<div class="grid grid-cols-2 gap-2">
				<Field label="Ukuran" id="prop-font-size">
					<Input
						id="prop-font-size"
						type="number"
						min={8}
						max={400}
						value={selectedLayer.fontSize}
						onchange={(e: Event) =>
							onUpdateLayer(selectedLayer.id, {
								fontSize: num(inputValue(e), selectedLayer.fontSize, 8, 400)
							})}
					/>
				</Field>
				<Field label="Ketebalan" id="prop-weight">
					<Select
						id="prop-weight"
						value={String(selectedLayer.fontWeight)}
						onchange={(e: Event) =>
							onUpdateLayer(selectedLayer.id, {
								fontWeight: Number(selectValue(e)) as 400 | 700
							})}
					>
						<option value="400">Normal (400)</option>
						<option value="700">Tebal (700)</option>
					</Select>
				</Field>
			</div>

			<div class="grid grid-cols-2 gap-2">
				<Field label="Warna teks" id="prop-text-fill">
					<Input
						id="prop-text-fill"
						type="color"
						class="h-10 w-full cursor-pointer p-1"
						value={selectedLayer.fill.slice(0, 7)}
						onchange={(e: Event) =>
							onUpdateLayer(selectedLayer.id, {
								fill: inputValue(e)
							})}
					/>
				</Field>
				<Field label="Perataan" id="prop-align">
					<Select
						id="prop-align"
						value={selectedLayer.align}
						onchange={(e: Event) =>
							onUpdateLayer(selectedLayer.id, {
								align: selectValue(e) as 'left' | 'center' | 'right'
							})}
					>
						<option value="left">Kiri</option>
						<option value="center">Tengah</option>
						<option value="right">Kanan</option>
					</Select>
				</Field>
			</div>

			<div class="flex flex-wrap gap-1.5">
				{#each STUDIO_PALETTES as palette (palette.key)}
					{#each palette.colors as color (color)}
						<button
							type="button"
							class="size-5 rounded border"
							style:background-color={color}
							title={`${palette.label} ${color}`}
							onclick={() => onUpdateLayer(selectedLayer.id, { fill: color })}
						></button>
					{/each}
				{/each}
			</div>

			<Field
				label="Tautkan harga produk (opsional)"
				id="prop-product"
				hint="Jika ditautkan, persetujuan poster memastikan harga jual produk belum berubah."
			>
				<Select
					id="prop-product"
					value={selectedLayer.productId ?? ''}
					onchange={(e: Event) => {
						const pid = selectValue(e);
						const chosen = products.find((p) => p.id === pid);
						onUpdateLayer(selectedLayer.id, {
							productId: pid || undefined,
							...(chosen && chosen.sellPriceIdr !== null
								? { text: formatRupiah(chosen.sellPriceIdr) }
								: {})
						});
					}}
				>
					<option value="">Tanpa produk</option>
					{#each products as prod (prod.id)}
						<option value={prod.id}>
							{prod.name}{prod.sellPriceIdr === null ? '' : ` · ${formatRupiah(prod.sellPriceIdr)}`}
						</option>
					{/each}
				</Select>
			</Field>
		{:else if selectedLayer.type === 'shape'}
			<Field label="Bentuk" id="prop-shape">
				<Select
					id="prop-shape"
					value={selectedLayer.shape}
					onchange={(e: Event) =>
						onUpdateLayer(selectedLayer.id, {
							shape: selectValue(e) as StudioShapeType
						})}
				>
					{#each STUDIO_SHAPE_TYPES as st (st)}
						<option value={st}>{shapeLabels[st]}</option>
					{/each}
				</Select>
			</Field>

			<div class="grid grid-cols-2 gap-2">
				<Field label="Warna isi" id="prop-shape-fill">
					<Input
						id="prop-shape-fill"
						type="color"
						class="h-10 w-full cursor-pointer p-1"
						value={selectedLayer.fill.slice(0, 7)}
						onchange={(e: Event) =>
							onUpdateLayer(selectedLayer.id, {
								fill: inputValue(e)
							})}
					/>
				</Field>
				<Field label="Radius sudut" id="prop-radius">
					<Input
						id="prop-radius"
						type="number"
						min={0}
						max={500}
						value={selectedLayer.cornerRadius}
						onchange={(e: Event) =>
							onUpdateLayer(selectedLayer.id, {
								cornerRadius: num(inputValue(e), selectedLayer.cornerRadius, 0, 500)
							})}
					/>
				</Field>
			</div>

			<div class="flex flex-wrap gap-1.5">
				{#each STUDIO_PALETTES as palette (palette.key)}
					{#each palette.colors as color (color)}
						<button
							type="button"
							class="size-5 rounded border"
							style:background-color={color}
							title={`${palette.label} ${color}`}
							onclick={() => onUpdateLayer(selectedLayer.id, { fill: color })}
						></button>
					{/each}
				{/each}
			</div>

			<div class="grid grid-cols-2 gap-2">
				<Field label="Garis tepi" id="prop-stroke">
					<Input
						id="prop-stroke"
						type="color"
						class="h-10 w-full cursor-pointer p-1"
						value={(selectedLayer.stroke ?? '#1B1B1B').slice(0, 7)}
						onchange={(e: Event) =>
							onUpdateLayer(selectedLayer.id, {
								stroke: inputValue(e),
								strokeWidth: selectedLayer.strokeWidth > 0 ? selectedLayer.strokeWidth : 2
							})}
					/>
				</Field>
				<Field label="Tebal garis" id="prop-stroke-w">
					<Input
						id="prop-stroke-w"
						type="number"
						min={0}
						max={100}
						value={selectedLayer.strokeWidth}
						onchange={(e: Event) => {
							const w = num(inputValue(e), 0, 0, 100);
							onUpdateLayer(selectedLayer.id, {
								strokeWidth: w,
								stroke: w === 0 ? null : (selectedLayer.stroke ?? '#1B1B1B')
							});
						}}
					/>
				</Field>
			</div>

			<Field
				label="Label di dalam bentuk (opsional)"
				id="prop-shape-label"
				hint="Kosongkan saat keluar untuk menghapus label."
			>
				<Textarea
					id="prop-shape-label"
					rows={2}
					maxlength={STUDIO_LIMITS.maxTextLength}
					placeholder="Misalnya: PROMO 50%"
					value={selectedLayer.label ?? ''}
					oninput={(e: Event) => onLiveText(selectedLayer.id, 'label', textValue(e))}
					onblur={() => onFinishText(selectedLayer.id, 'label')}
				/>
			</Field>

			<div class="grid grid-cols-2 gap-2">
				<Field label="Huruf label" id="prop-label-font">
					<Select
						id="prop-label-font"
						value={selectedLayer.labelFontFamily ?? 'Plus Jakarta Sans'}
						onchange={(e: Event) =>
							onUpdateLayer(selectedLayer.id, {
								labelFontFamily: selectValue(e) as (typeof STUDIO_FONT_NAMES)[number]
							})}
					>
						{#each STUDIO_FONT_NAMES as font (font)}
							<option value={font}>{font}</option>
						{/each}
					</Select>
				</Field>
				<Field label="Ukuran label" id="prop-label-size">
					<Input
						id="prop-label-size"
						type="number"
						min={8}
						max={400}
						placeholder="Otomatis"
						value={selectedLayer.labelFontSize ?? ''}
						onchange={(e: Event) => {
							const raw = inputValue(e).trim();
							onUpdateLayer(selectedLayer.id, {
								labelFontSize: raw ? num(raw, 28, 8, 400) : undefined
							});
						}}
					/>
				</Field>
			</div>

			<Field label="Warna label (opsional)" id="prop-label-color">
				<div class="flex items-center gap-2">
					<Input
						id="prop-label-color"
						type="color"
						class="h-10 w-16 cursor-pointer p-1"
						value={(selectedLayer.labelColor ?? '#FFFFFF').slice(0, 7)}
						onchange={(e: Event) =>
							onUpdateLayer(selectedLayer.id, {
								labelColor: inputValue(e)
							})}
					/>
					<Button
						type="button"
						variant="ghost"
						size="sm"
						class="h-9 text-xs"
						onclick={() =>
							onUpdateLayer(selectedLayer.id, {
								labelColor: undefined,
								labelFontSize: undefined
							})}
					>
						Kontras otomatis
					</Button>
				</div>
			</Field>
		{:else if selectedLayer.type === 'image'}
			<div class="grid grid-cols-2 gap-2">
				<Field label="Penyesuaian" id="prop-fit">
					<Select
						id="prop-fit"
						value={selectedLayer.fit}
						onchange={(e: Event) =>
							onUpdateLayer(selectedLayer.id, {
								fit: selectValue(e) as 'cover' | 'contain'
							})}
					>
						<option value="cover">Penuhi (cover)</option>
						<option value="contain">Muat penuh (contain)</option>
					</Select>
				</Field>
				<Field label="Radius sudut" id="prop-img-radius">
					<Input
						id="prop-img-radius"
						type="number"
						min={0}
						max={500}
						value={selectedLayer.cornerRadius}
						onchange={(e: Event) =>
							onUpdateLayer(selectedLayer.id, {
								cornerRadius: num(inputValue(e), selectedLayer.cornerRadius, 0, 500)
							})}
					/>
				</Field>
			</div>
		{/if}
	{:else}
		<div class="border-b pb-2">
			<h2 class="text-sm font-medium">Latar kanvas</h2>
		</div>
		<Field label="Warna latar" id="prop-bg-color">
			<div class="flex items-center gap-2">
				<Input
					id="prop-bg-color"
					type="color"
					class="h-10 w-16 cursor-pointer p-1"
					value={scene.background.color.slice(0, 7)}
					onchange={(e: Event) => onSetBackground(inputValue(e))}
				/>
				<span class="font-mono text-xs text-muted-foreground">{scene.background.color}</span>
			</div>
		</Field>
		<div class="flex flex-wrap gap-1.5">
			{#each STUDIO_PALETTES as palette (palette.key)}
				{#each palette.colors as color (color)}
					<button
						type="button"
						class="size-6 rounded-md border"
						style:background-color={color}
						title={`${palette.label} ${color}`}
						onclick={() => onSetBackground(color)}
					></button>
				{/each}
			{/each}
		</div>
	{/if}

	<div class="flex flex-col gap-2 border-t pt-3">
		<div class="flex items-center justify-between">
			<h2 class="text-sm font-medium">Layer ({scene.layers.length})</h2>
			<span class="text-xs text-muted-foreground">Atas di depan</span>
		</div>
		{#if scene.layers.length === 0}
			<p class="text-xs text-muted-foreground">Belum ada layer. Tambah dari panel kiri.</p>
		{:else}
			<ul class="flex max-h-72 flex-col gap-1 overflow-y-auto">
				{#each [...scene.layers].reverse() as layer, revIdx (layer.id)}
					{@const realIdx = scene.layers.length - 1 - revIdx}
					<li
						class={[
							'flex items-center gap-1 rounded-lg border px-2 py-1 text-xs',
							selectedId === layer.id ? 'border-primary bg-accent' : 'bg-background'
						]}
					>
						<button
							type="button"
							class="min-w-0 flex-1 truncate py-1 text-left font-medium"
							onclick={() => onSelect(layer.id)}
						>
							{layerTitle(layer, realIdx)}
						</button>
						<button
							type="button"
							class="rounded p-1 text-muted-foreground hover:text-foreground"
							title="Naikkan layer"
							disabled={realIdx >= scene.layers.length - 1}
							onclick={() => onMoveLayer(layer.id, 1)}
						>
							<ArrowUp class="size-3.5" />
						</button>
						<button
							type="button"
							class="rounded p-1 text-muted-foreground hover:text-foreground"
							title="Turunkan layer"
							disabled={realIdx <= 0}
							onclick={() => onMoveLayer(layer.id, -1)}
						>
							<ArrowDown class="size-3.5" />
						</button>
						<button
							type="button"
							class="rounded p-1 text-muted-foreground hover:text-foreground"
							title={layer.visible ? 'Sembunyikan' : 'Tampilkan'}
							onclick={() => onUpdateLayer(layer.id, { visible: !layer.visible })}
						>
							{#if layer.visible}
								<Eye class="size-3.5" />
							{:else}
								<EyeOff class="size-3.5" />
							{/if}
						</button>
						<button
							type="button"
							class="rounded p-1 text-muted-foreground hover:text-foreground"
							title={layer.locked ? 'Buka kunci' : 'Kunci'}
							onclick={() => onUpdateLayer(layer.id, { locked: !layer.locked })}
						>
							{#if layer.locked}
								<Lock class="size-3.5" />
							{:else}
								<LockOpen class="size-3.5" />
							{/if}
						</button>
						<button
							type="button"
							class="rounded p-1 text-muted-foreground hover:text-foreground"
							title="Duplikat"
							onclick={() => onDuplicateLayer(layer.id)}
						>
							<Copy class="size-3.5" />
						</button>
						<button
							type="button"
							class="rounded p-1 text-muted-foreground hover:text-destructive"
							title="Hapus"
							onclick={() => onDeleteLayer(layer.id)}
						>
							<Trash2 class="size-3.5" />
						</button>
					</li>
				{/each}
			</ul>
		{/if}
	</div>
</aside>
