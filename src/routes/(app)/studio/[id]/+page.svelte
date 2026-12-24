<script lang="ts">
	import DesignServiceIcon from '#lib/components/koneksi/DesignServiceIcon.svelte';
	import { enhance } from '$app/forms';
	import { goto, invalidate } from '$app/navigation';
	import { resolve } from '$app/paths';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import ActionForm from '#lib/components/forms/ActionForm.svelte';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import PosterDeleteDialog from '#lib/components/studio/PosterDeleteDialog.svelte';
	import PosterFields from '#lib/components/studio/PosterFields.svelte';
	import StudioEditor from '#lib/components/studio/StudioEditor.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { posterErrorLabels, posterStatusClasses, posterStatusLabels } from '#lib/format.js';
	import { figmaOpenUrl } from '#lib/studio/figma-url.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const poster = $derived(data.poster);
	const rendering = $derived(poster.status === 'antre' || poster.status === 'merender');
	let deleteOpen = $state(false);
	let syncingCanva = $state(false);
	const figmaUrl = $derived(
		figmaOpenUrl(poster.slotValues?.figmaFileKey, poster.slotValues?.figmaNodeId)
	);

	$effect(() => {
		if (!rendering || poster.scene) return;
		const timer = setInterval(() => void invalidate('studio:detail'), 2000);
		return () => clearInterval(timer);
	});
</script>

<svelte:head><title>{poster.title} · Nacel</title></svelte:head>

{#if poster.scene}
	<StudioEditor
		poster={{
			id: poster.id,
			title: poster.title,
			status: poster.status,
			renderFileId: poster.renderFileId,
			revisionOf: poster.revisionOf,
			errorCode: poster.errorCode,
			version: poster.version,
			updatedAt: poster.updatedAt,
			scene: poster.scene
		}}
		products={data.products}
		uploads={data.uploads}
	/>
{:else if data.template}
	{@const template = data.template}
	<div class="mx-auto flex w-full max-w-5xl flex-col gap-4 p-4 md:p-8">
		<a
			href={resolve('/(app)/studio')}
			class="inline-flex h-11 w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
		>
			<ArrowLeft class="size-4" /> Semua poster
		</a>
		<header class="flex flex-wrap items-start justify-between gap-3">
			<div class="flex flex-col gap-1">
				<h1 class="text-2xl font-semibold tracking-tight">{poster.title}</h1>
				<span
					class={[
						'w-fit rounded-full px-2 py-0.5 text-xs font-medium',
						posterStatusClasses[poster.status]
					]}
				>
					{posterStatusLabels[poster.status] ?? poster.status}
				</span>
			</div>
			<div class="flex flex-wrap items-center gap-2">
				{#if !poster.slotValues?.source}
					<form method="POST" action="?/salinKanvas">
						<Button type="submit" variant="outline" class="h-11">Salin ke editor kanvas</Button>
					</form>
				{/if}
				{#if poster.status === 'siap'}
					<ActionSheet
						label="Setujui poster"
						title={`Setujui ${poster.title}`}
						description="Poster ditandai disetujui. Harga di gambar dicek ulang ke harga jual produk. Tidak ada yang diposting ke medsos."
						action="?/setujui"
						submitLabel="Setujui"
					>
						{#snippet fields()}
							<input type="hidden" name="version" value={poster.version} />
							<p class="text-sm">
								Pastikan gambar sudah benar. Mengubah isi poster membatalkan persetujuan.
							</p>
						{/snippet}
					</ActionSheet>
				{/if}
				<Button
					type="button"
					variant="destructive"
					class="h-11"
					disabled={poster.status === 'merender'}
					onclick={() => {
						deleteOpen = true;
					}}
				>
					<Trash2 class="size-4" /> Hapus desain
				</Button>
			</div>
		</header>

		<SavedNotice done={form?.done} />
		{#if form && 'message' in form && form.message}
			<p
				class="rounded-lg border border-destructive/40 px-3 py-2 text-sm text-destructive"
				role="alert"
			>
				{form.message}
			</p>
		{/if}

		<div class="grid gap-4 lg:grid-cols-2 lg:items-start">
			<div class="flex flex-col gap-3">
				<div
					class="flex max-h-[36rem] min-h-64 items-center justify-center rounded-xl border bg-muted"
					style:aspect-ratio={`${template.width} / ${template.height}`}
				>
					{#if poster.renderFileId}
						<img
							src={resolve('/(app)/studio/berkas/[id]', { id: poster.renderFileId })}
							alt={`Poster ${poster.title}`}
							class="size-full rounded-xl object-contain"
						/>
					{:else if poster.status === 'gagal'}
						<span class="px-6 text-center text-sm text-destructive" role="alert">
							{posterErrorLabels[poster.errorCode ?? ''] ?? 'Render gagal.'}
						</span>
					{:else if poster.slotValues?.source === 'canva'}
						<span class="px-6 text-center text-sm text-muted-foreground" role="status">
							Gambar dari Canva belum ada. Isi desainnya di Canva, lalu tekan "Ambil gambar dari
							Canva".
						</span>
					{:else}
						<span class="text-sm text-muted-foreground" role="status">
							{poster.status === 'antre' ? 'Menunggu giliran render…' : 'Sedang dirender…'}
						</span>
					{/if}
				</div>
				{#if poster.status === 'gagal' && poster.renderFileId}
					<p class="text-sm text-destructive" role="alert">
						{posterErrorLabels[poster.errorCode ?? ''] ?? 'Render gagal.'} Gambar di atas adalah hasil
						sebelumnya.
					</p>
				{/if}
				{#if poster.status === 'disetujui'}
					<a
						class="inline-flex h-11 w-fit items-center text-sm underline underline-offset-4"
						href="{resolve('/(app)/medsos')}?poster={poster.id}"
					>
						Buat posting di Medsos
					</a>
				{/if}
				{#if poster.renderFileId && (poster.status === 'siap' || poster.status === 'disetujui')}
					<div class="flex flex-wrap items-center gap-4">
						<a
							class="inline-flex h-11 w-fit items-center text-sm underline underline-offset-4"
							href={resolve('/(app)/studio/berkas/[id]', { id: poster.renderFileId })}
							download={`${poster.title}.png`}
						>
							Unduh PNG
						</a>
						{#if typeof poster.slotValues?.canvaEditUrl === 'string'}
							{@const editUrl = poster.slotValues.canvaEditUrl}
							<Button
								type="button"
								variant="outline"
								size="sm"
								class="h-11"
								onclick={() => window.open(editUrl, '_blank', 'noopener,noreferrer')}
							>
								<DesignServiceIcon service="canva" class="size-4" />
								Buka di Canva
							</Button>
						{/if}
					</div>
				{:else if typeof poster.slotValues?.canvaEditUrl === 'string'}
					{@const editUrl = poster.slotValues.canvaEditUrl}
					<Button
						type="button"
						variant="outline"
						size="sm"
						class="h-11 w-fit"
						onclick={() => window.open(editUrl, '_blank', 'noopener,noreferrer')}
					>
						<DesignServiceIcon service="canva" class="size-4" />
						Buka di Canva
					</Button>
				{/if}
			</div>

			{#if poster.slotValues?.source === 'upload'}
				<section class="flex flex-col gap-3 rounded-xl border bg-card p-4">
					<h2 class="text-sm font-medium">Poster unggahan</h2>
					<p class="text-sm text-muted-foreground">
						Poster ini kamu unggah sendiri. Setujui supaya bisa dipakai di Medsos. Untuk mengganti
						gambarnya, unggah poster baru.
					</p>
					<Button
						variant="outline"
						href="{resolve('/(app)/studio/baru')}#unggah"
						class="h-11 w-fit"
					>
						Unggah poster lain
					</Button>
				</section>
			{:else if poster.slotValues?.source === 'canva' || poster.slotValues?.source === 'figma'}
				<section class="flex flex-col gap-3 rounded-xl border bg-card p-4">
					<h2 class="flex items-center gap-2 text-sm font-medium">
						{#if poster.slotValues?.source === 'figma'}
							<DesignServiceIcon service="figma" class="h-4 w-3" />
							Desain Figma
						{:else}
							<DesignServiceIcon service="canva" class="size-4" />
							Desain Canva
						{/if}
					</h2>
					<p class="text-sm text-muted-foreground">
						{poster.slotValues?.source === 'figma'
							? 'Poster ini diimpor dari frame Figma. Kamu bisa menyetujui dan mengunduh PNG di sini.'
							: 'Poster ini terhubung ke desain Canva. Isi atau ubah desainnya di Canva, lalu ambil gambarnya ke sini untuk disetujui. Setiap kali kamu mengubahnya lagi, ambil ulang gambarnya.'}
					</p>
					{#if poster.slotValues?.source === 'figma' && figmaUrl}
						<Button
							variant="outline"
							class="h-11 w-fit"
							href={figmaUrl}
							target="_blank"
							rel="noopener noreferrer"
						>
							<DesignServiceIcon service="figma" class="h-4 w-3" />
							Buka di Figma
						</Button>
					{/if}
					{#if poster.slotValues?.source === 'canva' && typeof poster.slotValues?.canvaDesignId === 'string'}
						<form
							method="POST"
							action="?/ambilCanva"
							use:enhance={({ formData }) => {
								formData.set('idempotencyKey', crypto.randomUUID());
								syncingCanva = true;
								return async ({ update }) => {
									await update();
									syncingCanva = false;
								};
							}}
						>
							<Button
								type="submit"
								class="h-11"
								disabled={syncingCanva || poster.status === 'merender'}
							>
								{syncingCanva
									? 'Mengambil gambar dari Canva…'
									: poster.renderFileId
										? 'Ambil ulang gambar dari Canva'
										: 'Ambil gambar dari Canva'}
							</Button>
						</form>
					{/if}
				</section>
			{:else}
				<section class="flex flex-col gap-3 rounded-xl border bg-card p-4">
					<h2 class="text-sm font-medium">
						{poster.status === 'gagal' ? 'Render ulang' : 'Ubah isi poster'}
					</h2>
					{#if poster.status === 'disetujui'}
						<p class="text-xs text-muted-foreground">
							Mengubah isi membatalkan persetujuan dan merender ulang.
						</p>
					{/if}
					<ActionForm
						action="?/ubah"
						submitLabel="Simpan dan render ulang"
						oncancel={() => goto(resolve('/(app)/studio'))}
						onsuccess={() => invalidate('studio:detail')}
						class="flex flex-col gap-4 [&_[data-slot=select]]:h-11 [&_input:not([type=checkbox])]:h-11"
					>
						{#snippet fields()}
							<input type="hidden" name="templateKey" value={template.key} />
							<input type="hidden" name="version" value={poster.version} />
							<Field label="Nama poster" id="nama-poster">
								<Input
									id="nama-poster"
									name="title"
									required
									maxlength={120}
									value={poster.title}
								/>
							</Field>
							<PosterFields {template} products={data.products} values={poster.slotValues} />
						{/snippet}
					</ActionForm>
				</section>
			{/if}
		</div>
	</div>
	<PosterDeleteDialog
		target={{ id: poster.id, title: poster.title, status: poster.status, version: poster.version }}
		bind:open={deleteOpen}
		action="?/hapus"
		onDeleted={() => goto(resolve('/(app)/studio'), { state: { dihapus: true } })}
	/>
{/if}
