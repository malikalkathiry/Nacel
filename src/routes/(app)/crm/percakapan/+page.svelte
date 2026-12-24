<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import MessagesSquare from '@lucide/svelte/icons/messages-square';
	import Plus from '@lucide/svelte/icons/plus';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import {
		channelKindLabels,
		personChannelKinds,
		type ChannelKind
	} from '#lib/contact-channels.js';
	import { messageDirectionLabels, messageDirections } from '#lib/crm/activity.js';
	import { formatDateTime } from '#lib/format.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<ModulePage
	done={form?.done}
	title="Percakapan"
	description="Pesan dengan pelanggan dari semua saluran, satu percakapan per orang per saluran."
	emptyTitle="Belum ada percakapan"
	emptyDescription="Catat pesan yang kamu terima atau kirim di luar Nacel. Pesan masuk otomatis dari saluran akan muncul di sini setelah saluran itu tersambung."
	agentRequest={{
		label: 'Minta agen merangkum percakapan',
		prompt: 'Rangkum percakapan yang perlu dibalas.'
	}}
	icon={MessagesSquare}
	hasData={data.conversations.length > 0}
>
	{#snippet actions()}
		{@render logMessage()}
	{/snippet}
	{#snippet emptyAction()}
		{@render logMessage()}
	{/snippet}

	<ul class="flex flex-col divide-y rounded-xl border bg-card">
		{#each data.conversations as conversation (conversation.id)}
			<li>
				<a
					class="flex flex-col gap-0.5 px-4 py-3 hover:bg-accent/50"
					href={resolve('/(app)/crm/percakapan/[id]', { id: conversation.id })}
				>
					<span class="flex flex-wrap items-baseline justify-between gap-2">
						<span class="font-medium">
							{conversation.contactName ??
								conversation.leadName ??
								conversation.peerName ??
								conversation.peer}
						</span>
						<span class="text-xs text-muted-foreground">
							{[
								channelKindLabels[conversation.channel as ChannelKind],
								formatDateTime(conversation.lastMessageAt, page.data.timezone),
								conversation.needsReply
									? 'Perlu dibalas'
									: conversation.status === 'selesai'
										? 'Selesai'
										: null
							]
								.filter(Boolean)
								.join(' · ')}
						</span>
					</span>
					<span class="truncate text-sm text-muted-foreground">
						{conversation.lastDirection === 'keluar' ? 'Kamu: ' : ''}{conversation.lastBody ?? ''}
					</span>
				</a>
			</li>
		{/each}
	</ul>
</ModulePage>

{#snippet logMessage()}
	<ActionSheet
		label="Catat pesan"
		icon={Plus}
		title="Catat pesan"
		description="Hanya mencatat pesan yang terjadi di luar Nacel. Tidak ada pesan yang dikirim."
		action="?/logMessage"
		submitLabel="Simpan pesan"
	>
		{#snippet fields()}
			<Field label="Lewat" id="saluran-pesan">
				<Select id="saluran-pesan" name="channel" value="whatsapp">
					{#each personChannelKinds as channel (channel)}
						<option value={channel}>{channelKindLabels[channel]}</option>
					{/each}
				</Select>
			</Field>
			<Field
				label="Nomor atau akun lawan bicara"
				id="lawan-pesan"
				hint="Contoh: 0812 3456 7890 atau nama akun Instagram"
			>
				<Input id="lawan-pesan" name="peer" required maxlength={200} />
			</Field>
			<Field label="Nama (opsional)" id="nama-pesan">
				<Input id="nama-pesan" name="peerName" maxlength={120} />
			</Field>
			<Field label="Arah" id="arah-pesan">
				<Select id="arah-pesan" name="direction" value="masuk">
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
{/snippet}
