<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import Check from '@lucide/svelte/icons/check';
	import MessageSquarePlus from '@lucide/svelte/icons/message-square-plus';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import Send from '@lucide/svelte/icons/send';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { channelKindLabels, type ChannelKind } from '#lib/contact-channels.js';
	import { messageDirectionLabels, messageDirections } from '#lib/crm/activity.js';
	import { formatDateTime } from '#lib/format.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const conversation = $derived(data.conversation);
	const name = $derived(
		conversation.contactName ?? conversation.leadName ?? conversation.peerName ?? conversation.peer
	);
	const closed = $derived(conversation.status === 'selesai');
</script>

<svelte:head>
	<title>{name} · Nacel</title>
</svelte:head>

<div class="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 md:p-8">
	<header class="flex flex-col gap-2">
		<Button
			variant="ghost"
			size="sm"
			class="h-11 w-fit px-2"
			href={resolve('/(app)/crm/percakapan')}
		>
			<ArrowLeft class="size-4" />
			Percakapan
		</Button>
		<h1 class="text-2xl font-semibold tracking-tight">{name}</h1>
		<p class="text-sm text-muted-foreground">
			{[
				channelKindLabels[conversation.channel as ChannelKind],
				conversation.peer,
				closed ? 'Selesai' : conversation.needsReply ? 'Perlu dibalas' : null
			]
				.filter(Boolean)
				.join(' · ')}
		</p>
		<div class="flex flex-wrap gap-2">
			{#if conversation.contactId}
				<Button
					variant="outline"
					class="h-11"
					href={resolve('/(app)/crm/kontak/[id]', { id: conversation.contactId })}
				>
					Buka kontak
				</Button>
			{:else if conversation.leadId}
				<Button
					variant="outline"
					class="h-11"
					href={resolve('/(app)/crm/lead/[id]', { id: conversation.leadId })}
				>
					Buka lead
				</Button>
			{/if}
			{#if conversation.channel === 'whatsapp'}
				<ActionSheet
					label="Balas lewat WhatsApp"
					icon={Send}
					title="Kirim balasan WhatsApp"
					description="Pesan langsung dikirim dari nomor WhatsApp yang tersambung di Koneksi, dan tercatat di Audit."
					action="?/replyWhatsapp"
					submitLabel="Kirim pesan"
				>
					{#snippet fields()}
						<input type="hidden" name="peer" value={conversation.peer} />
						<Field label="Pesan" id="balasan">
							<Textarea id="balasan" name="message" required maxlength={2000} rows={4} />
						</Field>
					{/snippet}
				</ActionSheet>
			{/if}
			<ActionSheet
				label="Catat pesan"
				icon={MessageSquarePlus}
				variant="outline"
				title="Catat pesan"
				description="Hanya mencatat pesan yang terjadi di luar Nacel. Tidak ada pesan yang dikirim."
				action="?/logMessage"
				submitLabel="Simpan pesan"
			>
				{#snippet fields()}
					<input type="hidden" name="channel" value={conversation.channel} />
					<input type="hidden" name="peer" value={conversation.peer} />
					<Field label="Arah" id="arah-pesan">
						<Select id="arah-pesan" name="direction" value="keluar">
							{#each messageDirections as direction (direction)}
								<option value={direction}>{messageDirectionLabels[direction]}</option>
							{/each}
						</Select>
					</Field>
					<Field label="Isi pesan" id="isi-pesan">
						<Textarea id="isi-pesan" name="body" required maxlength={4000} rows={4} />
					</Field>
				{/snippet}
			</ActionSheet>
			<ActionSheet
				label={closed ? 'Buka lagi' : 'Tandai selesai'}
				icon={closed ? RotateCcw : Check}
				variant="outline"
				title={closed ? 'Buka percakapan lagi?' : 'Tandai percakapan selesai?'}
				description="Pesan masuk berikutnya membuka percakapan lagi. Tercatat di Audit."
				action="?/setStatus"
				submitLabel={closed ? 'Buka lagi' : 'Tandai selesai'}
			>
				{#snippet fields()}
					<input type="hidden" name="conversationId" value={conversation.id} />
					<input type="hidden" name="version" value={conversation.version} />
					<input type="hidden" name="status" value={closed ? 'terbuka' : 'selesai'} />
				{/snippet}
			</ActionSheet>
		</div>
	</header>

	<SavedNotice done={form?.done} />

	<ul class="flex flex-col gap-2">
		{#each conversation.messages as message (message.id)}
			<li
				class="flex max-w-[85%] flex-col gap-0.5 rounded-xl border px-4 py-2.5 {message.direction ===
				'keluar'
					? 'self-end bg-accent'
					: 'self-start bg-card'}"
			>
				<p class="text-sm break-words whitespace-pre-wrap">{message.body}</p>
				<span class="text-xs text-muted-foreground">
					{formatDateTime(message.occurredAt, page.data.timezone)}
					{message.source === 'manual' ? ' · dicatat manual' : ''}
				</span>
			</li>
		{/each}
	</ul>
</div>
