<script lang="ts">
	import { page } from '$app/state';
	import {
		activityKindLabels,
		messageDirectionLabels,
		type ActivityKind
	} from '#lib/crm/activity.js';
	import { channelKindLabels, type ChannelKind } from '#lib/contact-channels.js';
	import { formatDateTime } from '#lib/format.js';
	import type { TimelineItem } from '#lib/server/crm/read.js';

	let { items }: { items: TimelineItem[] } = $props();

	const author = { user: 'Kamu', agent: 'Agen', system: 'Sistem' } as const;
	const label = (item: TimelineItem) =>
		item.source === 'pesan'
			? `Pesan ${item.channel ? channelKindLabels[item.channel as ChannelKind] : ''}`.trim()
			: activityKindLabels[item.kind as ActivityKind];
	const meta = (item: TimelineItem) =>
		[
			formatDateTime(item.occurredAt, page.data.timezone),
			item.direction ? messageDirectionLabels[item.direction] : null,
			item.scope && item.scope !== 'kontak' ? item.scope : null,
			item.source === 'aktivitas' && item.createdByType
				? author[item.createdByType as keyof typeof author]
				: null
		]
			.filter(Boolean)
			.join(' · ');
</script>

{#if items.length === 0}
	<p class="rounded-xl border border-dashed bg-card px-4 py-6 text-sm text-muted-foreground">
		Belum ada aktivitas. Catatan, panggilan, pesan, dan perubahan tahap akan muncul di sini.
	</p>
{:else}
	<ul class="flex flex-col divide-y rounded-xl border bg-card">
		{#each items as item (item.id)}
			<li class="flex flex-col gap-0.5 px-4 py-3">
				<div class="flex flex-wrap items-baseline justify-between gap-2">
					<span class="text-sm font-medium">{label(item)}</span>
					<span class="text-xs text-muted-foreground">{meta(item)}</span>
				</div>
				<p class="text-sm break-words whitespace-pre-wrap">{item.body}</p>
			</li>
		{/each}
	</ul>
{/if}
