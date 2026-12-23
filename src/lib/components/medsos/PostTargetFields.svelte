<script lang="ts">
	import { untrack } from 'svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import {
		captionHasLink,
		platformRuleError,
		socialChannelStatusLabels,
		type SocialChannelStatus,
		type SocialPlatform
	} from '#lib/medsos/posts.js';

	type ChannelOption = {
		id: string;
		platform: SocialPlatform;
		displayName: string;
		status: SocialChannelStatus;
		allowSchedulePosts: boolean;
	};

	let {
		channels,
		selected,
		caption = '',
		idPrefix
	}: {
		channels: ChannelOption[];
		selected: string[];
		caption?: string;
		idPrefix: string;
	} = $props();

	let picked = $state(untrack(() => [...selected]));
	let text = $state(untrack(() => caption));

	const pickedChannels = $derived(channels.filter((ch) => picked.includes(ch.id)));
	const instagramLinkHint = $derived(
		captionHasLink(text) && pickedChannels.some((ch) => ch.platform === 'instagram')
	);
	const lengthProblem = $derived(
		pickedChannels
			.map((ch) => platformRuleError(ch.platform, text, true))
			.find((message) => message !== null && message.startsWith('Caption'))
	);
</script>

<fieldset class="flex flex-col gap-2">
	<legend class="text-sm font-medium">Kanal target</legend>
	<div class="flex flex-col gap-1.5 rounded-lg border p-2">
		{#each channels as ch (ch.id)}
			<label class="flex min-h-11 cursor-pointer items-center gap-2 px-2 text-sm">
				<input type="checkbox" name="channelIds" value={ch.id} bind:group={picked} class="size-4" />
				<span class="min-w-0 flex-1 truncate">{ch.displayName}</span>
				<span class="text-xs text-muted-foreground">
					{socialChannelStatusLabels[ch.status]}{ch.allowSchedulePosts ? '' : ' · jadwal nonaktif'}
				</span>
			</label>
		{/each}
	</div>
</fieldset>
<Field label="Caption" id="{idPrefix}-caption">
	<Textarea
		id="{idPrefix}-caption"
		name="caption"
		required
		maxlength={2200}
		rows={4}
		placeholder="Tulis isi posting..."
		bind:value={text}
	/>
	{#if lengthProblem}
		<p class="text-xs text-destructive" role="alert">{lengthProblem}</p>
	{/if}
	{#if instagramLinkHint}
		<p class="text-xs text-muted-foreground" role="note">
			Tautan di caption Instagram tidak bisa diklik. Taruh tautannya di bio Instagram-mu, lalu tulis
			"link di bio" di caption.
		</p>
	{/if}
</Field>
