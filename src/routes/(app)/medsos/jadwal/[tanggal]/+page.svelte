<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import PostChannelBadges from '#lib/components/medsos/PostChannelBadges.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { dateLabel, formatTime } from '#lib/format.js';
	import { socialPostStatusClasses, socialPostStatusLabels } from '#lib/medsos/posts.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();

	const backHref = $derived(
		resolve(
			`/(app)/medsos?tampilan=minggu${data.weekStart === data.today ? '' : `&minggu=${data.weekStart}`}`
		)
	);
</script>

<svelte:head>
	<title>Jadwal {dateLabel(data.date)} · Nacel</title>
</svelte:head>

<div class="flex flex-col gap-4 p-4 md:p-6">
	<a
		href={backHref}
		class="inline-flex min-h-11 w-fit items-center text-sm text-muted-foreground hover:text-foreground"
	>
		<ChevronLeft class="size-4" /> Jadwal
	</a>

	<header class="flex flex-wrap items-center justify-between gap-3">
		<div class="flex flex-col gap-1">
			<h1 class="text-xl font-semibold">{dateLabel(data.date)}</h1>
			<p class="text-sm text-muted-foreground">
				{data.posts.length === 0 ? 'Tidak ada jadwal.' : `${data.posts.length} jadwal`}
			</p>
		</div>
		<div class="flex items-center gap-1">
			<Button
				variant="outline"
				class="h-11 px-3"
				aria-label="Hari sebelumnya"
				href={resolve('/(app)/medsos/jadwal/[tanggal]', { tanggal: data.prevDate })}
			>
				<ChevronLeft class="size-4" />
			</Button>
			{#if data.date !== data.today}
				<Button
					variant="outline"
					class="h-11"
					href={resolve('/(app)/medsos/jadwal/[tanggal]', { tanggal: data.today })}
				>
					Hari ini
				</Button>
			{/if}
			<Button
				variant="outline"
				class="h-11 px-3"
				aria-label="Hari berikutnya"
				href={resolve('/(app)/medsos/jadwal/[tanggal]', { tanggal: data.nextDate })}
			>
				<ChevronRight class="size-4" />
			</Button>
		</div>
	</header>

	{#if data.posts.length === 0}
		<section
			class="rounded-xl border border-dashed bg-card px-6 py-12 text-center text-sm text-muted-foreground"
		>
			Belum ada posting yang dijadwalkan pada hari ini.
		</section>
	{:else}
		<ul class="flex flex-col gap-2">
			{#each data.posts as post (post.id)}
				<li>
					<a
						href={resolve('/(app)/medsos/[id]', { id: post.id })}
						class="flex min-h-14 items-center gap-4 rounded-xl border bg-card px-4 py-3 hover:bg-muted/50"
					>
						<span class="w-14 shrink-0 text-base font-semibold tabular-nums">
							{formatTime(post.scheduledAt!, page.data.timezone)}
						</span>
						<span class="flex min-w-0 flex-1 flex-col gap-1">
							<span class="truncate font-medium">{post.title}</span>
							{#if post.posterTitle}
								<span class="truncate text-xs text-muted-foreground">
									Poster: {post.posterTitle}
								</span>
							{/if}
							<PostChannelBadges channels={post.channels} />
						</span>
						<span
							class="shrink-0 rounded-full px-2 py-0.5 text-xs font-medium {socialPostStatusClasses[
								post.status
							]}"
						>
							{socialPostStatusLabels[post.status]}
						</span>
					</a>
				</li>
			{/each}
		</ul>
	{/if}
</div>
