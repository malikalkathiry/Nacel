<script lang="ts">
	import { invalidate } from '$app/navigation';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import ImagePlus from '@lucide/svelte/icons/image-plus';
	import Plus from '@lucide/svelte/icons/plus';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { posterStatusClasses, posterStatusLabels } from '#lib/format.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	const busy = $derived(data.posters.some((p) => p.status === 'antre' || p.status === 'merender'));

	$effect(() => {
		if (!busy) return;
		const timer = setInterval(() => void invalidate('studio:daftar'), 2000);
		return () => clearInterval(timer);
	});
</script>

<ModulePage
	title="Studio poster"
	description="Poster promosi dari template. Harga selalu diambil dari harga jual produk."
	emptyTitle="Belum ada poster"
	emptyDescription="Buat poster pertama dari template, isi judul, pilih produk, dan Nacel merendernya."
	icon={ImagePlus}
	hasData={data.posters.length > 0}
>
	{#snippet actions()}
		{@render create()}
	{/snippet}
	{#snippet emptyAction()}
		{@render create()}
	{/snippet}

	<SavedNotice done={page.state.dibuat ? 'draf poster baru' : undefined} />
	<ul class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
		{#each data.posters as poster (poster.id)}
			<li class="overflow-hidden rounded-xl border bg-card">
				<a href={resolve('/(app)/studio/[id]', { id: poster.id })} class="flex flex-col">
					<div class="flex items-center justify-center bg-muted" style:aspect-ratio={poster.aspect}>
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
										? 'Menunggu worker…'
										: poster.status === 'merender'
											? 'Sedang dirender…'
											: poster.status === 'draf'
												? 'Draf kanvas'
												: 'Belum ada gambar'}
							</span>
						{/if}
					</div>
					<div class="flex flex-col gap-1 p-3">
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
					</div>
				</a>
			</li>
		{/each}
	</ul>
</ModulePage>

{#snippet create()}
	<Button href={resolve('/(app)/studio/baru')} class="h-11">
		<Plus class="size-4" /> Poster baru
	</Button>
{/snippet}
