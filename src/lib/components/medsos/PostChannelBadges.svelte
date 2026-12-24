<script lang="ts">
	import SocialPlatformIcon from '#lib/components/koneksi/SocialPlatformIcon.svelte';
	import type { SocialPlatform } from '#lib/medsos/posts.js';

	let {
		channels
	}: {
		channels: { platform: SocialPlatform; displayName: string; targetStatus: string | null }[];
	} = $props();
</script>

{#if channels.length === 0}
	<span class="text-xs text-muted-foreground">Tanpa kanal</span>
{:else}
	<span class="flex flex-wrap items-center gap-1.5">
		{#each channels as ch, idx (`${ch.platform}-${ch.displayName}-${idx}`)}
			<span
				class="inline-flex items-center gap-1 rounded-full border bg-muted/40 px-2 py-0.5 text-xs {ch.targetStatus ===
				'gagal'
					? 'border-destructive/40 text-destructive'
					: ''}"
			>
				<SocialPlatformIcon platform={ch.platform} class="size-3.5 shrink-0" />
				<span class="truncate">{ch.displayName}</span>
				{#if ch.targetStatus === 'gagal'}<span>· gagal</span>{/if}
			</span>
		{/each}
	</span>
{/if}
