<script lang="ts">
	import { resolve } from '$app/paths';
	import ArrowLeft from '@lucide/svelte/icons/arrow-left';
	import ListChecks from '@lucide/svelte/icons/list-checks';
	import MessageSquarePlus from '@lucide/svelte/icons/message-square-plus';
	import NotebookPen from '@lucide/svelte/icons/notebook-pen';
	import PhoneCall from '@lucide/svelte/icons/phone-call';
	import Tag from '@lucide/svelte/icons/tag';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import {
		messageDirections,
		messageDirectionLabels,
		taskPriorities,
		taskPriorityLabels
	} from '#lib/crm/activity.js';
	import { channelKindLabels, type PersonChannel } from '#lib/contact-channels.js';
	import type { TaskItem, TimelineItem } from '#lib/server/crm/read.js';
	import TaskList from './TaskList.svelte';
	import Timeline from './Timeline.svelte';

	let {
		kind,
		ownerId,
		title,
		meta,
		tags,
		channels = [],
		tasks,
		timeline,
		done
	}: {
		kind: 'kontak' | 'lead' | 'deal';
		ownerId: string;
		title: string;
		meta: string;
		tags?: string[];
		channels?: PersonChannel[];
		tasks: TaskItem[];
		timeline: TimelineItem[];
		done?: string;
	} = $props();

	const back = $derived(
		{
			kontak: { href: resolve('/(app)/crm'), label: 'Kontak' },
			lead: { href: resolve('/(app)/crm/lead'), label: 'Lead' },
			deal: { href: resolve('/(app)/crm/deal'), label: 'Deal' }
		}[kind]
	);
	const ownerField = $derived({ kontak: 'contactId', lead: 'leadId', deal: 'dealId' }[kind]);
	const messageChannels = $derived([...new Set(channels.map((channel) => channel.kind))]);
</script>

<svelte:head>
	<title>{title} · Nacel</title>
</svelte:head>

<div class="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 md:p-8">
	<header class="flex flex-col gap-2">
		<Button variant="ghost" size="sm" class="h-11 w-fit px-2" href={back.href}>
			<ArrowLeft class="size-4" />
			{back.label}
		</Button>
		<h1 class="text-2xl font-semibold tracking-tight">{title}</h1>
		{#if meta}<p class="text-sm text-muted-foreground">{meta}</p>{/if}
		{#if tags}
			<p class="flex flex-wrap items-center gap-1.5 text-sm">
				{#each tags as tag (tag)}
					<span class="rounded-full border bg-muted px-2.5 py-0.5 text-xs">{tag}</span>
				{:else}
					<span class="text-xs text-muted-foreground">Belum ada tag</span>
				{/each}
			</p>
		{/if}
		<div class="flex flex-wrap gap-2">
			<ActionSheet
				label="Catat"
				icon={NotebookPen}
				variant="outline"
				title="Catat ke linimasa"
				description="Catatan tidak bisa diubah setelah disimpan. Koreksi dengan catatan baru."
				action="?/addActivity"
				submitLabel="Simpan catatan"
			>
				{#snippet fields()}
					<input type="hidden" name={ownerField} value={ownerId} />
					<input type="hidden" name="kind" value="catatan" />
					<Field label="Catatan" id="catatan-linimasa">
						<Textarea id="catatan-linimasa" name="body" required maxlength={2000} rows={4} />
					</Field>
				{/snippet}
			</ActionSheet>
			<ActionSheet
				label="Catat panggilan"
				icon={PhoneCall}
				variant="outline"
				title="Catat panggilan"
				description="Hanya mencatat panggilan yang sudah terjadi. Tidak ada panggilan yang dilakukan."
				action="?/addActivity"
				submitLabel="Simpan panggilan"
			>
				{#snippet fields()}
					<input type="hidden" name={ownerField} value={ownerId} />
					<input type="hidden" name="kind" value="panggilan" />
					<Field label="Arah" id="arah-panggilan">
						<Select id="arah-panggilan" name="direction" value="keluar">
							{#each messageDirections as direction (direction)}
								<option value={direction}>
									{direction === 'masuk' ? 'Dia menelepon kamu' : 'Kamu menelepon dia'}
								</option>
							{/each}
						</Select>
					</Field>
					<Field label="Ringkasan" id="ringkasan-panggilan">
						<Textarea id="ringkasan-panggilan" name="body" required maxlength={2000} rows={4} />
					</Field>
				{/snippet}
			</ActionSheet>
			<ActionSheet
				label="Tambah tugas"
				icon={ListChecks}
				variant="outline"
				title="Tambah tugas tindak lanjut"
				description="Tugas yang lewat tenggat muncul di ringkasan harian agen."
				action="?/addTask"
				submitLabel="Simpan tugas"
			>
				{#snippet fields()}
					<input type="hidden" name={ownerField} value={ownerId} />
					<Field label="Judul" id="judul-tugas">
						<Input id="judul-tugas" name="title" required maxlength={200} />
					</Field>
					<Field label="Tenggat (opsional)" id="tenggat-tugas">
						<Input id="tenggat-tugas" name="dueDate" type="date" />
					</Field>
					<Field label="Prioritas" id="prioritas-tugas">
						<Select id="prioritas-tugas" name="priority" value="sedang">
							{#each taskPriorities as priority (priority)}
								<option value={priority}>{taskPriorityLabels[priority]}</option>
							{/each}
						</Select>
					</Field>
					<Field label="Catatan (opsional)" id="catatan-tugas">
						<Textarea id="catatan-tugas" name="notes" maxlength={1000} rows={3} />
					</Field>
				{/snippet}
			</ActionSheet>
			{#if tags}
				<ActionSheet
					label="Atur tag"
					icon={Tag}
					variant="outline"
					title="Atur tag"
					description="Pisahkan dengan koma. Daftar ini menggantikan tag yang sekarang."
					action="?/setTags"
					submitLabel="Simpan tag"
				>
					{#snippet fields()}
						<input type="hidden" name={ownerField} value={ownerId} />
						<Field label="Tag" id="tag-daftar" hint="Contoh: pelanggan setia, reseller">
							<Input id="tag-daftar" name="tags" value={tags.join(', ')} maxlength={500} />
						</Field>
					{/snippet}
				</ActionSheet>
			{/if}
			{#if messageChannels.length > 0}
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
						<input type="hidden" name={ownerField} value={ownerId} />
						<Field label="Lewat" id="saluran-pesan">
							<Select id="saluran-pesan" name="channel" value={messageChannels[0]}>
								{#each messageChannels as channel (channel)}
									<option value={channel}>{channelKindLabels[channel]}</option>
								{/each}
							</Select>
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
			{/if}
		</div>
	</header>

	<SavedNotice {done} />

	<section class="flex flex-col gap-2">
		<h2 class="text-sm font-medium text-muted-foreground">
			Tugas ({tasks.filter((task) => task.status === 'terbuka').length} terbuka)
		</h2>
		<TaskList {tasks} emptyText="Belum ada tugas. Tambahkan tindak lanjut supaya tidak terlewat." />
	</section>

	<section class="flex flex-col gap-2">
		<h2 class="text-sm font-medium text-muted-foreground">Linimasa</h2>
		<Timeline items={timeline} />
	</section>
</div>
