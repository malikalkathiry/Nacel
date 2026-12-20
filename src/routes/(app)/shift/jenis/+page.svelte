<script lang="ts">
	import Archive from '@lucide/svelte/icons/archive';
	import Clock from '@lucide/svelte/icons/clock';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Plus from '@lucide/svelte/icons/plus';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import { clock, crossesMidnight } from '#lib/shift/times.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<ModulePage
	title="Jenis shift"
	description="Pola jam kerja yang dipakai di Roster, misalnya Pagi atau Malam."
	emptyTitle="Belum ada jenis shift"
	emptyDescription="Tambahkan jenis shift pertama, lalu pakai di Roster."
	icon={Clock}
	hasData={data.shiftTypes.length > 0}
>
	{#snippet actions()}
		{@render addShiftType()}
	{/snippet}
	{#snippet emptyAction()}
		{@render addShiftType()}
	{/snippet}

	<SavedNotice done={form?.done} />

	<ul class="flex flex-col divide-y rounded-xl border bg-card">
		{#each data.shiftTypes as shiftType (shiftType.id)}
			<li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
				<div class="flex min-w-0 flex-col gap-0.5">
					<span class="font-medium">{shiftType.name}</span>
					<span class="text-xs text-muted-foreground">
						{clock(shiftType.startTime)}–{clock(shiftType.endTime)}{crossesMidnight(
							shiftType.startTime,
							shiftType.endTime
						)
							? ' · lewat tengah malam'
							: ''}
					</span>
				</div>
				<div class="flex gap-1">
					{@render editShiftType(shiftType)}
					{@render archiveShiftType(shiftType)}
				</div>
			</li>
		{/each}
	</ul>
</ModulePage>

{#snippet addShiftType()}
	<ActionSheet
		label="Tambah jenis shift"
		icon={Plus}
		title="Tambah jenis shift"
		description="Bila jam selesai lebih awal dari jam mulai, shift berakhir keesokan harinya."
		action="?/createShiftType"
		submitLabel="Simpan jenis shift"
	>
		{#snippet fields()}
			<Field label="Nama" id="nama-jenis">
				<Input id="nama-jenis" name="name" required maxlength={60} />
			</Field>
			<Field label="Jam mulai" id="mulai-jenis">
				<Input id="mulai-jenis" name="startTime" type="time" required />
			</Field>
			<Field label="Jam selesai" id="selesai-jenis">
				<Input id="selesai-jenis" name="endTime" type="time" required />
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet editShiftType(shiftType: (typeof data.shiftTypes)[number])}
	<ActionSheet
		label="Ubah"
		icon={Pencil}
		variant="ghost"
		size="sm"
		title="Ubah jenis shift"
		description="Jam baru hanya berlaku untuk shift yang ditambahkan sesudahnya."
		action="?/updateShiftType"
		submitLabel="Simpan perubahan"
	>
		{#snippet fields()}
			<input type="hidden" name="shiftTypeId" value={shiftType.id} />
			<input type="hidden" name="version" value={shiftType.version} />
			<Field label="Nama" id={`nama-${shiftType.id}`}>
				<Input
					id={`nama-${shiftType.id}`}
					name="name"
					required
					maxlength={60}
					value={shiftType.name}
				/>
			</Field>
			<Field label="Jam mulai" id={`mulai-${shiftType.id}`}>
				<Input
					id={`mulai-${shiftType.id}`}
					name="startTime"
					type="time"
					required
					value={clock(shiftType.startTime)}
				/>
			</Field>
			<Field label="Jam selesai" id={`selesai-${shiftType.id}`}>
				<Input
					id={`selesai-${shiftType.id}`}
					name="endTime"
					type="time"
					required
					value={clock(shiftType.endTime)}
				/>
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet archiveShiftType(shiftType: (typeof data.shiftTypes)[number])}
	<ActionSheet
		label="Arsipkan"
		icon={Archive}
		variant="ghost"
		size="sm"
		title={`Arsipkan ${shiftType.name}?`}
		description="Jenis shift tidak bisa dipakai untuk shift baru. Shift yang sudah ada tetap tampil, dan semuanya tercatat di Audit."
		action="?/archiveShiftType"
		submitLabel="Arsipkan jenis shift"
	>
		{#snippet fields()}
			<input type="hidden" name="shiftTypeId" value={shiftType.id} />
			<input type="hidden" name="version" value={shiftType.version} />
		{/snippet}
	</ActionSheet>
{/snippet}
