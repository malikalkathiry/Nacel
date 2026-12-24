<script lang="ts">
	import Check from '@lucide/svelte/icons/check';
	import Pencil from '@lucide/svelte/icons/pencil';
	import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
	import X from '@lucide/svelte/icons/x';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import {
		taskPriorities,
		taskPriorityLabels,
		taskStatusLabels,
		type TaskPriority,
		type TaskStatus
	} from '#lib/crm/activity.js';
	import type { TaskItem } from '#lib/server/crm/read.js';

	let {
		tasks,
		showOwner = false,
		emptyText = 'Belum ada tugas.'
	}: { tasks: TaskItem[]; showOwner?: boolean; emptyText?: string } = $props();

	const next = (task: TaskItem): { status: TaskStatus; label: string; icon: typeof Check }[] =>
		task.status === 'terbuka'
			? [
					{ status: 'selesai', label: 'Selesai', icon: Check },
					{ status: 'dibatalkan', label: 'Batalkan', icon: X }
				]
			: [{ status: 'terbuka', label: 'Buka lagi', icon: RotateCcw }];
</script>

{#if tasks.length === 0}
	<p class="rounded-xl border border-dashed bg-card px-4 py-6 text-sm text-muted-foreground">
		{emptyText}
	</p>
{:else}
	<ul class="flex flex-col divide-y rounded-xl border bg-card">
		{#each tasks as task (task.id)}
			<li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
				<div class="flex min-w-0 flex-col gap-0.5">
					<span
						class="font-medium {task.status === 'terbuka'
							? ''
							: 'text-muted-foreground line-through'}"
					>
						{task.title}
					</span>
					<span class="text-xs {task.overdue ? 'text-destructive' : 'text-muted-foreground'}">
						{[
							task.dueDate
								? `Tenggat ${task.dueDate}${task.overdue ? ' (terlambat)' : ''}`
								: 'Tanpa tenggat',
							taskPriorityLabels[task.priority as TaskPriority],
							task.status === 'terbuka' ? null : taskStatusLabels[task.status],
							showOwner ? task.ownerName : null
						]
							.filter(Boolean)
							.join(' · ')}
					</span>
					{#if task.notes}
						<span class="text-xs break-words whitespace-pre-wrap text-muted-foreground">
							{task.notes}
						</span>
					{/if}
				</div>
				<div class="flex flex-wrap gap-1">
					{#each next(task) as change (change.status)}
						<ActionSheet
							label={change.label}
							icon={change.icon}
							variant="ghost"
							size="sm"
							title={`${change.label}: ${task.title}?`}
							description="Perubahan status tugas tercatat di Audit dan linimasa."
							action="?/setTaskStatus"
							submitLabel={change.label}
						>
							{#snippet fields()}
								<input type="hidden" name="taskId" value={task.id} />
								<input type="hidden" name="version" value={task.version} />
								<input type="hidden" name="status" value={change.status} />
							{/snippet}
						</ActionSheet>
					{/each}
					{#if task.status === 'terbuka'}
						<ActionSheet
							label="Ubah"
							icon={Pencil}
							variant="ghost"
							size="sm"
							title="Ubah tugas"
							description="Kosongkan tenggat atau catatan untuk menghapusnya."
							action="?/updateTask"
							submitLabel="Simpan perubahan"
						>
							{#snippet fields()}
								<input type="hidden" name="taskId" value={task.id} />
								<input type="hidden" name="version" value={task.version} />
								<Field label="Judul" id={`judul-${task.id}`}>
									<Input
										id={`judul-${task.id}`}
										name="title"
										required
										maxlength={200}
										value={task.title}
									/>
								</Field>
								<Field label="Tenggat (opsional)" id={`tenggat-${task.id}`}>
									<Input
										id={`tenggat-${task.id}`}
										name="dueDate"
										type="date"
										value={task.dueDate ?? ''}
									/>
								</Field>
								<Field label="Prioritas" id={`prioritas-${task.id}`}>
									<Select id={`prioritas-${task.id}`} name="priority" value={task.priority}>
										{#each taskPriorities as priority (priority)}
											<option value={priority}>{taskPriorityLabels[priority]}</option>
										{/each}
									</Select>
								</Field>
								<Field label="Catatan (opsional)" id={`catatan-${task.id}`}>
									<Textarea
										id={`catatan-${task.id}`}
										name="notes"
										maxlength={1000}
										rows={3}
										value={task.notes ?? ''}
									/>
								</Field>
							{/snippet}
						</ActionSheet>
					{/if}
				</div>
			</li>
		{/each}
	</ul>
{/if}
