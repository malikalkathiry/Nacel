<script lang="ts">
	import SocialPlatformIcon from '#lib/components/koneksi/SocialPlatformIcon.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { formatDateTime } from '#lib/format.js';
	import type { SocialEngagement } from '#lib/server/medsos/insights.js';

	let { week, month }: { week: SocialEngagement; month: SocialEngagement } = $props();

	let days = $state<7 | 30>(7);
	const current = $derived(days === 7 ? week : month);
	const number = new Intl.NumberFormat('id-ID');
	const show = (value: number | null) => (value === null ? '—' : number.format(value));

	const metrics = [
		{ key: 'likes', label: 'Suka' },
		{ key: 'comments', label: 'Komentar' },
		{ key: 'shares', label: 'Dibagikan' },
		{ key: 'views', label: 'Tayangan' },
		{ key: 'reach', label: 'Jangkauan' }
	] as const;

	const statusLabels = {
		tersedia: 'Tersedia',
		menunggu_sinkron: 'Menunggu sinkron',
		butuh_addon: 'Butuh add-on Analytics',
		tidak_tersedia: 'Tidak tersedia',
		gagal: 'Gagal ditarik',
		belum_ditarik: 'Belum ditarik'
	};
	const statusClasses = {
		tersedia: 'bg-primary/10 text-primary',
		menunggu_sinkron: 'bg-muted text-muted-foreground',
		butuh_addon: 'bg-muted text-muted-foreground',
		tidak_tersedia: 'bg-muted text-muted-foreground',
		gagal: 'bg-destructive/10 text-destructive',
		belum_ditarik: 'bg-muted text-muted-foreground'
	};
</script>

<section
	aria-labelledby="engagement-title"
	class="flex flex-col gap-3 rounded-xl border bg-card p-4"
>
	<div class="flex flex-wrap items-center justify-between gap-2">
		<div>
			<h2 id="engagement-title" class="text-sm font-semibold">Engagement posting</h2>
			<p class="text-xs text-muted-foreground">
				Angka terbaru dari posting yang terbit {days} hari terakhir, ditarik otomatis sekali sehari.
			</p>
		</div>
		<div class="flex gap-1" role="group" aria-label="Pilih periode engagement">
			{#each [7, 30] as const as option (option)}
				<Button
					type="button"
					size="sm"
					class="h-9"
					variant={days === option ? 'default' : 'outline'}
					aria-pressed={days === option}
					onclick={() => (days = option)}
				>
					{option} hari
				</Button>
			{/each}
		</div>
	</div>

	{#if current.channels.length === 0}
		<p class="rounded-lg border border-dashed bg-muted/20 p-3 text-xs text-muted-foreground">
			Belum ada kanal yang dipantau. Nyalakan
			<span class="font-medium text-foreground">Pantau insight mingguan</span> di Atur pantauan pada kanal
			yang tersambung, lalu angka like, komentar, dan jangkauan postinganmu muncul di sini.
		</p>
	{:else}
		<div class="grid grid-cols-2 gap-2 sm:grid-cols-5">
			{#each metrics as metric (metric.key)}
				<div class="rounded-lg border bg-muted/20 p-3">
					<p class="text-xs text-muted-foreground">{metric.label}</p>
					<p
						class="mt-1 text-lg font-semibold tabular-nums"
						title={current.totals[metric.key] === null
							? 'Platform tidak melaporkan angka ini'
							: undefined}
					>
						{show(current.totals[metric.key])}
					</p>
				</div>
			{/each}
		</div>
		<p class="text-xs text-muted-foreground">
			{current.measuredPosts} dari {current.publishedPosts} posting terbit sudah punya angka. Tanda —
			berarti platform tidak melaporkan angka itu.
		</p>

		<div class="flex flex-col gap-2">
			<h3 class="text-xs font-semibold text-muted-foreground">Posting terlaris</h3>
			{#if current.topPosts.length === 0}
				<p class="rounded-lg border border-dashed bg-muted/20 p-3 text-xs text-muted-foreground">
					Belum ada angka posting untuk periode ini. Angka muncul setelah postinganmu terbit dan
					insight-nya ditarik.
				</p>
			{:else}
				<ol class="flex flex-col divide-y rounded-lg border">
					{#each current.topPosts as post, index (`${post.postId}-${post.channelId}`)}
						<li class="flex flex-wrap items-center gap-x-3 gap-y-1 p-3 text-sm">
							<span class="w-5 text-xs font-semibold text-muted-foreground tabular-nums">
								{index + 1}
							</span>
							<SocialPlatformIcon platform={post.platform} class="size-4 shrink-0" />
							<span class="min-w-0 flex-1 truncate font-medium">{post.title}</span>
							<span class="text-xs text-muted-foreground">{post.channelName}</span>
							<span class="text-xs tabular-nums">
								{show(post.likes)} suka · {show(post.comments)} komentar · {show(post.shares)} dibagikan
							</span>
						</li>
					{/each}
				</ol>
			{/if}
		</div>

		<ul class="flex flex-col gap-1.5" aria-label="Status insight per kanal">
			{#each current.channels as channel (channel.channelId)}
				<li class="flex flex-wrap items-center gap-2 text-xs">
					<SocialPlatformIcon platform={channel.platform} class="size-3.5 shrink-0" />
					<span class="font-medium">{channel.displayName}</span>
					<span class="rounded-full px-2 py-0.5 font-medium {statusClasses[channel.status]}">
						{statusLabels[channel.status]}
					</span>
					{#if channel.followers !== null}
						<span class="tabular-nums">
							{show(channel.followers)} pengikut{channel.followersChange !== null
								? ` (${channel.followersChange >= 0 ? '+' : ''}${number.format(channel.followersChange)})`
								: ''}
						</span>
					{/if}
					{#if channel.reason}
						<span class="text-muted-foreground">{channel.reason}</span>
					{:else if channel.status === 'belum_ditarik'}
						<span class="text-muted-foreground">
							Belum pernah ditarik; kanal harus aktif agar insight-nya diambil.
						</span>
					{/if}
					{#if channel.lastPulledAt}
						<span class="text-muted-foreground">· {formatDateTime(channel.lastPulledAt)}</span>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}
</section>
