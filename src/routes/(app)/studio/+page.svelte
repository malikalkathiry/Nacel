<script lang="ts">
	import DesignServiceIcon from '#lib/components/koneksi/DesignServiceIcon.svelte';
	import { enhance } from '$app/forms';
	import { goto, invalidate } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { DropdownMenu } from 'bits-ui';
	import CalendarClock from '@lucide/svelte/icons/calendar-clock';
	import Download from '@lucide/svelte/icons/download';
	import EllipsisVertical from '@lucide/svelte/icons/ellipsis-vertical';
	import ImagePlus from '@lucide/svelte/icons/image-plus';
	import Plus from '@lucide/svelte/icons/plus';
	import Sparkles from '@lucide/svelte/icons/sparkles';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import Upload from '@lucide/svelte/icons/upload';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import SubNavTabs from '#lib/components/shell/SubNavTabs.svelte';
	import DesignServiceDialog from '#lib/components/studio/DesignServiceDialog.svelte';
	import PosterDeleteDialog from '#lib/components/studio/PosterDeleteDialog.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import {
		formatDateTime,
		formatFileSize,
		posterStatusClasses,
		posterStatusLabels
	} from '#lib/format.js';
	import { photoroomHowItWorks, photoroomNotConfiguredMessage } from '#lib/studio/photoroom.js';
	import type { PageProps } from './$types';

	type PosterCard = PageProps['data']['posters'][number];
	type UploadCard = PageProps['data']['uploads'][number];

	let { data, form }: PageProps = $props();
	const busy = $derived(data.posters.some((p) => p.status === 'antre' || p.status === 'merender'));
	let deleteTarget = $state<PosterCard | null>(null);
	let deleteOpen = $state(false);
	let deletedTitle = $state('');
	let creatingFrom = $state<string | null>(null);
	let canvaOpen = $state(false);
	let figmaOpen = $state(false);

	const studioPath = resolve('/(app)/studio');
	const onAssets = $derived(page.url.searchParams.get('tab') === 'aset');
	const tabs = $derived([
		{ href: studioPath, label: 'Poster', active: !onAssets },
		{ href: `${studioPath}?tab=aset`, label: 'Aset & PhotoRoom', active: onAssets }
	]);
	const aiHref = `${resolve('/(app)/agen')}?pesan=${encodeURIComponent('Buatkan poster promosi di Studio untuk ')}`;
	const canSchedule = (poster: PosterCard) =>
		poster.status === 'siap' || poster.status === 'disetujui';

	const isPhotoroom = (item: UploadCard) => item.name?.startsWith('photoroom-') ?? false;
	const uploadLabel = (item: UploadCard) =>
		isPhotoroom(item) ? 'Hasil PhotoRoom' : (item.name ?? 'Foto unggahan');
	const downloadName = (item: UploadCard) => {
		const base = uploadLabel(item);
		return /\.[a-z0-9]{3,4}$/i.test(base) ? base : `${base}.${item.mime.split('/')[1]}`;
	};

	$effect(() => {
		if (!busy) return;
		const timer = setInterval(() => void invalidate('studio:daftar'), 2000);
		return () => clearInterval(timer);
	});

	function promptDelete(poster: PosterCard) {
		deleteTarget = poster;
		deleteOpen = true;
	}
</script>

{#snippet designServicesLink()}
	<a
		href="{resolve('/(app)/koneksi')}#desain-studio"
		class="inline-flex h-11 items-center gap-2 rounded-md border px-3 text-sm font-medium transition-colors hover:bg-accent"
	>
		<DesignServiceIcon service="canva" class="size-4" />
		<DesignServiceIcon service="figma" class="h-4 w-3" />
		{data.canvaConnected || data.figmaConnected
			? [data.canvaConnected ? 'Canva' : null, data.figmaConnected ? 'Figma' : null]
					.filter(Boolean)
					.join(' & ') + ' terhubung'
			: 'Hubungkan Canva / Figma'}
	</a>
{/snippet}

{#snippet entrances()}
	<Button href={aiHref} class="h-11">
		<Sparkles class="size-4" /> Buat dengan AI + Foto
	</Button>
	<Button variant="outline" href={resolve('/(app)/studio/baru')} class="h-11">
		<Plus class="size-4" /> Buat kanvas
	</Button>
	<Button variant="outline" href="{resolve('/(app)/studio/baru')}#unggah" class="h-11">
		<Upload class="size-4" /> Unggah / Template
	</Button>
	{#if data.canvaConnected}
		<Button variant="outline" class="h-11" onclick={() => (canvaOpen = true)}>
			<DesignServiceIcon service="canva" class="size-4" /> Buat di Canva
		</Button>
	{/if}
	{#if data.figmaConnected}
		<Button variant="outline" class="h-11" onclick={() => (figmaOpen = true)}>
			<DesignServiceIcon service="figma" class="h-4 w-3" /> Impor dari Figma
		</Button>
	{/if}
	{@render designServicesLink()}
{/snippet}

<SubNavTabs label="Bagian Studio" {tabs} />

<ModulePage
	done={page.state.dibuat ? 'draf poster baru' : undefined}
	title="Studio poster"
	description="Buat poster promosi dengan agen AI, kanvas Studio, Canva, atau Figma. Harga diambil dari katalog produk."
	emptyTitle={onAssets ? 'Belum ada foto' : 'Belum ada poster'}
	emptyDescription={onAssets
		? `Lampirkan foto lewat agen atau minta agen merapikan foto dengan PhotoRoom. Hasilnya muncul di sini. ${data.composioApiConfigured ? photoroomHowItWorks : photoroomNotConfiguredMessage}`
		: 'Buat poster pertama atau minta agen menyusun desain dengan Studio/Canva.'}
	icon={ImagePlus}
	hasData={onAssets ? data.uploads.length > 0 : data.posters.length > 0}
>
	{#snippet actions()}
		{@render entrances()}
	{/snippet}
	{#snippet emptyAction()}
		<div class="flex flex-wrap justify-center gap-2">
			{@render entrances()}
		</div>
	{/snippet}

	{#if deletedTitle || page.state.dihapus}
		<p class="rounded-lg border bg-muted px-4 py-3 text-sm" role="status">
			{deletedTitle ? `Desain "${deletedTitle}" dihapus.` : 'Desain poster dihapus.'}
			<a class="underline underline-offset-4" href={resolve('/(app)/audit')}>Lihat di Audit</a>
		</p>
	{/if}

	{#if onAssets}
		<p class="rounded-lg border bg-muted px-4 py-3 text-sm text-muted-foreground">
			{data.composioApiConfigured ? photoroomHowItWorks : photoroomNotConfiguredMessage}
		</p>
		{#if form && 'message' in form && form.message}
			<p
				class="rounded-lg border border-destructive/40 px-3 py-2 text-sm text-destructive"
				role="alert"
			>
				{form.message}
			</p>
		{/if}
		<ul class="grid gap-3 min-[480px]:grid-cols-2 lg:grid-cols-3">
			{#each data.uploads as item (item.id)}
				<li class="flex flex-col overflow-hidden rounded-xl border bg-card">
					<div class="flex aspect-square items-center justify-center bg-muted">
						<img
							src={resolve('/(app)/studio/berkas/[id]', { id: item.id })}
							alt={uploadLabel(item)}
							class="size-full object-contain"
							loading="lazy"
						/>
					</div>
					<div class="flex flex-col gap-1 p-3">
						<span class="truncate font-medium">{uploadLabel(item)}</span>
						<span class="text-xs text-muted-foreground">
							{isPhotoroom(item) ? 'PhotoRoom' : 'Unggahan'} · {formatFileSize(item.sizeBytes)} · {formatDateTime(
								item.createdAt,
								page.data.timezone
							)}
						</span>
					</div>
					<div class="mt-auto flex flex-wrap gap-2 p-3 pt-0">
						<Button
							variant="outline"
							class="h-11"
							href={resolve('/(app)/studio/berkas/[id]', { id: item.id })}
							download={downloadName(item)}
						>
							<Download class="size-4" /> Unduh
						</Button>
						<form
							method="POST"
							action="?/dariFoto"
							use:enhance={({ formData }) => {
								formData.set('idempotencyKey', crypto.randomUUID());
								creatingFrom = item.id;
								return async ({ update }) => {
									await update();
									creatingFrom = null;
								};
							}}
						>
							<input type="hidden" name="fileId" value={item.id} />
							<input
								type="hidden"
								name="title"
								value={`Poster ${uploadLabel(item).replace(/\.[a-z0-9]{3,4}$/i, '')}`}
							/>
							<Button type="submit" class="h-11" disabled={creatingFrom !== null}>
								<ImagePlus class="size-4" />
								{creatingFrom === item.id ? 'Membuat…' : 'Buat poster dari foto ini'}
							</Button>
						</form>
					</div>
				</li>
			{/each}
		</ul>
	{:else}
		<ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
			{#each data.posters as poster (poster.id)}
				<li class="flex flex-col overflow-hidden rounded-xl border bg-card">
					<a
						href={resolve('/(app)/studio/[id]', { id: poster.id })}
						class="flex items-center justify-center bg-muted"
						style:aspect-ratio={poster.aspect}
					>
						{#if poster.renderFileId}
							<img
								src={resolve('/(app)/studio/berkas/[id]', { id: poster.renderFileId })}
								alt={`Poster ${poster.title}`}
								class="size-full object-contain"
								loading="lazy"
							/>
						{:else}
							<span class="text-sm text-muted-foreground">
								{poster.status === 'gagal'
									? 'Render gagal'
									: poster.status === 'antre'
										? 'Menunggu giliran render…'
										: poster.status === 'merender'
											? 'Sedang dirender…'
											: poster.status === 'draf'
												? 'Draf kanvas'
												: 'Belum ada gambar'}
							</span>
						{/if}
					</a>
					<div class="flex items-start justify-between gap-2 p-3">
						<a
							href={resolve('/(app)/studio/[id]', { id: poster.id })}
							class="flex min-w-0 flex-1 flex-col gap-1"
						>
							<span class="truncate font-medium">{poster.title}</span>
							<span class="text-xs text-muted-foreground">{poster.templateName}</span>
							<span
								class={[
									'w-fit rounded-full px-2 py-0.5 text-xs font-medium',
									posterStatusClasses[poster.status]
								]}
							>
								{posterStatusLabels[poster.status] ?? poster.status}
							</span>
						</a>
						<DropdownMenu.Root>
							<DropdownMenu.Trigger>
								{#snippet child({ props })}
									<Button
										{...props}
										type="button"
										variant="ghost"
										size="icon"
										class="size-11 shrink-0"
										aria-label={`Aksi ${poster.title}`}
									>
										<EllipsisVertical class="size-4" />
									</Button>
								{/snippet}
							</DropdownMenu.Trigger>
							<DropdownMenu.Portal>
								<DropdownMenu.Content
									align="end"
									sideOffset={4}
									class="z-50 min-w-44 rounded-lg border bg-popover p-1 text-popover-foreground shadow-md"
								>
									<DropdownMenu.Item
										class="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm outline-none data-highlighted:bg-accent"
										onSelect={() => void goto(resolve('/(app)/studio/[id]', { id: poster.id }))}
									>
										Buka desain
									</DropdownMenu.Item>
									<DropdownMenu.Item
										disabled={poster.status === 'merender'}
										class="flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-destructive outline-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-destructive/10"
										onSelect={() => promptDelete(poster)}
									>
										<Trash2 class="size-4" /> Hapus desain
									</DropdownMenu.Item>
								</DropdownMenu.Content>
							</DropdownMenu.Portal>
						</DropdownMenu.Root>
					</div>
					{#if canSchedule(poster) || poster.renderFileId}
						<div class="mt-auto flex flex-wrap gap-2 p-3 pt-0">
							{#if canSchedule(poster)}
								<Button
									variant={poster.status === 'disetujui' ? 'default' : 'outline'}
									class="h-11"
									href="{resolve('/(app)/medsos')}?poster={poster.id}"
								>
									<CalendarClock class="size-4" /> Jadwalkan ke Medsos
								</Button>
							{/if}
							{#if poster.renderFileId}
								<Button
									variant="outline"
									class="h-11"
									href={resolve('/(app)/studio/berkas/[id]', { id: poster.renderFileId })}
									download={`${poster.title}.png`}
								>
									<Download class="size-4" /> Unduh PNG
								</Button>
							{/if}
						</div>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</ModulePage>

{#if data.canvaConnected}
	<DesignServiceDialog service="canva" bind:open={canvaOpen} />
{/if}
{#if data.figmaConnected}
	<DesignServiceDialog service="figma" bind:open={figmaOpen} />
{/if}

<PosterDeleteDialog
	target={deleteTarget}
	bind:open={deleteOpen}
	action="?/hapus"
	onDeleted={async () => {
		deletedTitle = deleteTarget?.title ?? '';
		deleteTarget = null;
		await invalidate('studio:daftar');
	}}
/>
