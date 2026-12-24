<script lang="ts">
	import ListChecks from '@lucide/svelte/icons/list-checks';
	import Plus from '@lucide/svelte/icons/plus';
	import TaskList from '#lib/components/crm/TaskList.svelte';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { taskPriorities, taskPriorityLabels } from '#lib/crm/activity.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const groups = $derived(
		[
			{ title: 'Terlambat', tasks: data.open.filter((task) => task.overdue) },
			{ title: 'Hari ini', tasks: data.open.filter((task) => task.dueDate === data.today) },
			{
				title: 'Berikutnya',
				tasks: data.open.filter((task) => !task.overdue && task.dueDate !== data.today)
			},
			{ title: 'Selesai terakhir', tasks: data.done }
		].filter((group) => group.tasks.length > 0)
	);
</script>

<ModulePage
	done={form?.done}
	title="Tugas"
	description="Tindak lanjut pelanggan beserta tenggatnya. Tugas yang terlambat ikut masuk ringkasan harian agen."
	emptyTitle="Belum ada tugas"
	emptyDescription="Catat tindak lanjut pertamamu, atau minta agen mencatatnya."
	agentRequest={{ label: 'Minta agen membuat tugas', prompt: 'Buat tugas tindak lanjut: ' }}
	icon={ListChecks}
	hasData={data.open.length > 0 || data.done.length > 0}
>
	{#snippet actions()}
		{@render addTask()}
	{/snippet}
	{#snippet emptyAction()}
		{@render addTask()}
	{/snippet}

	{#each groups as group (group.title)}
		<section class="flex flex-col gap-2">
			<h2 class="text-sm font-medium text-muted-foreground">
				{group.title} ({group.tasks.length})
			</h2>
			<TaskList tasks={group.tasks} showOwner />
		</section>
	{/each}
</ModulePage>

{#snippet addTask()}
	<ActionSheet
		label="Tambah tugas"
		icon={Plus}
		title="Tambah tugas"
		description="Tugas baru tercatat di Audit."
		action="?/addTask"
		submitLabel="Simpan tugas"
	>
		{#snippet fields()}
			<Field label="Judul" id="judul-tugas">
				<Input id="judul-tugas" name="title" required maxlength={200} />
			</Field>
			<Field label="Terkait (opsional)" id="terkait-tugas">
				<Select id="terkait-tugas" name="owner" value="">
					<option value="">Tanpa kontak, lead, atau deal</option>
					{#each data.owners as owner (owner.value)}
						<option value={owner.value}>{owner.label}</option>
					{/each}
				</Select>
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
{/snippet}
