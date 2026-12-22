<script lang="ts">
	import DesignServiceIcon from '#lib/components/koneksi/DesignServiceIcon.svelte';
	import { goto, invalidate } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { DropdownMenu } from 'bits-ui';
	import EllipsisVertical from '@lucide/svelte/icons/ellipsis-vertical';
	import ImagePlus from '@lucide/svelte/icons/image-plus';
	import Plus from '@lucide/svelte/icons/plus';
	import Upload from '@lucide/svelte/icons/upload';
	import Trash2 from '@lucide/svelte/icons/trash-2';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import PosterDeleteDialog from '#lib/components/studio/PosterDeleteDialog.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { posterStatusClasses, posterStatusLabels } from '#lib/format.js';
	import type { PageProps } from './$types';

	type PosterCard = PageProps['data']['posters'][number];

	let { data }: PageProps = $props();
	const busy = $derived(data.posters.some((p) => p.status === 'antre' || p.status === 'merender'));
	let deleteTarget = $state<PosterCard | null>(null);
	let deleteOpen = $state(false);
	let deletedTitle = $state('');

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

<ModulePage
	done={page.state.dibuat ? 'draf poster baru' : undefined}
	title="Studio poster"
	description="Buat poster promosi dengan Studio Nacel, Canva, Figma, dan PhotoRoom. Harga diambil dari katalog produk."
	emptyTitle="Belum ada poster"
	emptyDescription="Buat poster pertama atau minta agen menyusun desain dengan Studio/Canva."
	icon={ImagePlus}
	hasData={data.posters.length > 0}
>
	{#snippet actions()}
		{@render designServicesLink()}
		{@render create()}
	{/snippet}
	{#snippet emptyAction()}
		<div class="flex flex-wrap justify-center gap-2">
			{@render designServicesLink()}
			{@render create()}
		</div>
	{/snippet}

	{#if deletedTitle || page.state.dihapus}
		<p class="rounded-lg border bg-muted px-4 py-3 text-sm" role="status">
			{deletedTitle ? `Desain "${deletedTitle}" dihapus.` : 'Desain poster dihapus.'}
			<a class="underline underline-offset-4" href={resolve('/(app)/audit')}>Lihat di Audit</a>
		</p>
	{/if}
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
									class="size-9 shrink-0"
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
			</li>
		{/each}
	</ul>
</ModulePage>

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

{#snippet create()}
	<Button variant="outline" href="{resolve('/(app)/studio/baru')}#unggah" class="h-11">
		<Upload class="size-4" /> Unggah poster
	</Button>
	<Button href={resolve('/(app)/studio/baru')} class="h-11">
		<Plus class="size-4" /> Poster baru
	</Button>
{/snippet}
