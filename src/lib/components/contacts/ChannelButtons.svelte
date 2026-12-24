<script lang="ts">
	import Mail from '@lucide/svelte/icons/mail';
	import Phone from '@lucide/svelte/icons/phone';
	import DesignServiceIcon from '#lib/components/koneksi/DesignServiceIcon.svelte';
	import SocialPlatformIcon from '#lib/components/koneksi/SocialPlatformIcon.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import {
		channelButtonLabels,
		channelHref,
		channelKindLabels,
		type PersonChannel
	} from '#lib/contact-channels.js';

	let { channels, name }: { channels: PersonChannel[]; name: string } = $props();

	const links = $derived(
		channels.flatMap((channel) => {
			const href = channel.verified ? channelHref(channel.kind, channel.value) : null;
			return href ? [{ ...channel, href }] : [];
		})
	);
	const labels = $derived(channelButtonLabels(links));
</script>

{#each links as link (link.id)}
	<Button
		href={link.href}
		target={link.kind === 'telepon' || link.kind === 'email' ? undefined : '_blank'}
		rel="noopener noreferrer"
		variant="ghost"
		size="sm"
		class="h-11"
		title={link.value}
		aria-label={`${channelKindLabels[link.kind]} ${name}: ${link.value}`}
	>
		{#if link.kind === 'whatsapp'}
			<DesignServiceIcon service="whatsapp" class="size-4" />
		{:else if link.kind === 'telepon'}
			<Phone class="size-4" />
		{:else if link.kind === 'email'}
			<Mail class="size-4" />
		{:else if link.kind === 'instagram' || link.kind === 'facebook' || link.kind === 'threads' || link.kind === 'tiktok'}
			<SocialPlatformIcon platform={link.kind} class="size-4" />
		{/if}
		{labels.get(link.id)}
	</Button>
{/each}
