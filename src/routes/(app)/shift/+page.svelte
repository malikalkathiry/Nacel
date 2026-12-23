<script lang="ts">
	import CalendarClock from '@lucide/svelte/icons/calendar-clock';
	import ChevronLeft from '@lucide/svelte/icons/chevron-left';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import Plus from '@lucide/svelte/icons/plus';
	import Send from '@lucide/svelte/icons/send';
	import { enhance, type SubmitFunction } from '$app/forms';
	import { resolve } from '$app/paths';
	import ActionForm from '#lib/components/forms/ActionForm.svelte';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import * as Sheet from '#lib/components/ui/sheet/index.js';
	import {
		clockLabel,
		crossesMidnight,
		dateLabel,
		monthBounds,
		monthLabel
	} from '#lib/shift/times.js';
	import HoverGlide from '#lib/components/HoverGlide.svelte';
	import { HoverHighlight } from '#lib/hover-highlight.svelte.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
	const cellGlide = new HoverHighlight();

	let rosterScroller = $state<HTMLDivElement>();

	let scrolledMonth = '';

	$effect(() => {
		if (!rosterScroller || scrolledMonth === data.month) return;
		scrolledMonth = data.month;
		const today = rosterScroller.querySelector<HTMLElement>('th[aria-current="date"]');
		const staffColumn = rosterScroller.querySelector<HTMLElement>('thead th');
		rosterScroller.scrollLeft =
			today && staffColumn ? today.offsetLeft - staffColumn.offsetWidth : 0;
	});

	type Shift = (typeof data.shifts)[number];

	const weekdays = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
	const days = $derived(
		Array.from({ length: monthBounds(data.month).lastDay }, (_, index) => {
			const date = `${data.month}-${String(index + 1).padStart(2, '0')}`;
			return {
				date,
				number: index + 1,
				weekday: weekdays[new Date(`${date}T00:00:00Z`).getUTCDay()]
			};
		})
	);

	const shiftsByCell = $derived(
		Map.groupBy(data.shifts, (shift) => `${shift.staffId}|${shift.workDate}`)
	);
	const cellShifts = (staffId: string, date: string): Shift[] =>
		shiftsByCell.get(`${staffId}|${date}`) ?? [];

	const drafts = $derived(data.shifts.filter((shift) => shift.status === 'draf'));
	const releasedCount = $derived(data.shifts.length - drafts.length);
	const defaultDate = $derived(data.today.startsWith(data.month) ? data.today : `${data.month}-01`);
	const hasAssignable = $derived(data.activeStaff.length > 0 && data.shiftTypes.length > 0);

	let selected = $state<{ staffId: string; staffName: string; date: string } | null>(null);
	let sheetOpen = $state(false);
	let removeMessage = $state('');
	const selectedShifts = $derived(selected ? cellShifts(selected.staffId, selected.date) : []);

	const removeSubmit: SubmitFunction = ({ formData }) => {
		removeMessage = '';
		formData.set('idempotencyKey', crypto.randomUUID());
		return async ({ result, update }) => {
			if (result.type === 'failure') {
				removeMessage =
					(result.data as { message?: string } | undefined)?.message ?? 'Gagal menghapus shift.';
				return;
			}
			if (result.type === 'error') {
				removeMessage = 'Belum ada kepastian shift terhapus. Muat ulang halaman untuk memeriksa.';
				return;
			}
			await update();
		};
	};

	const openCell = (staffId: string, staffName: string, date: string) => {
		selected = { staffId, staffName, date };
		removeMessage = '';
		sheetOpen = true;
	};
</script>

<ModulePage
	done={form?.done}
	title="Roster"
	description="Jadwal shift per bulan. Shift berstatus draf bisa diubah sampai roster dirilis."
	emptyTitle="Belum ada staf"
	emptyDescription="Tambahkan staf di tab Staf dan jenis shift di tab Jenis shift, lalu susun roster di sini."
	icon={CalendarClock}
	hasData={data.staff.length > 0}
>
	{#snippet actions()}
		{@render assignAction()}
		{@render releaseAction()}
	{/snippet}

	<div class="flex flex-wrap items-center justify-between gap-3">
		<div class="flex items-center gap-1">
			<a
				href={resolve(`/(app)/shift?bulan=${data.previousMonth}`)}
				aria-label="Bulan sebelumnya"
				class="flex size-11 items-center justify-center rounded-md border hover:bg-muted"
			>
				<ChevronLeft class="size-4" />
			</a>
			<h2 class="min-w-40 px-2 text-center text-base font-medium">{monthLabel(data.month)}</h2>
			<a
				href={resolve(`/(app)/shift?bulan=${data.nextMonth}`)}
				aria-label="Bulan berikutnya"
				class="flex size-11 items-center justify-center rounded-md border hover:bg-muted"
			>
				<ChevronRight class="size-4" />
			</a>
			{#if data.month !== data.currentMonth}
				<a
					href={resolve('/(app)/shift')}
					class="ml-1 flex h-11 items-center rounded-md border px-3 text-sm hover:bg-muted"
				>
					Bulan ini
				</a>
			{/if}
		</div>
		<p class="text-xs text-muted-foreground" role="note">
			<span class="mr-3">
				<span class="mr-1 inline-block size-2.5 rounded-sm border border-dashed border-foreground"
				></span>Draf: {drafts.length}
			</span>
			<span>
				<span class="mr-1 inline-block size-2.5 rounded-sm bg-primary"></span>Dirilis: {releasedCount}
			</span>
		</p>
	</div>

	<div class="relative overflow-x-auto rounded-xl border bg-card" bind:this={rosterScroller}>
		<HoverGlide highlight={cellGlide} class="rounded-md bg-row-hover" />
		<table class="relative w-max min-w-full border-collapse text-sm">
			<caption class="sr-only">Roster {monthLabel(data.month)}</caption>
			<thead>
				<tr>
					<th
						scope="col"
						class="sticky left-0 z-10 min-w-36 border-r border-b bg-card px-3 py-2 text-left font-medium"
					>
						Staf
					</th>
					{#each days as day (day.date)}
						<th
							scope="col"
							aria-current={day.date === data.today ? 'date' : undefined}
							class="min-w-20 border-b px-2 py-2 text-center font-medium {day.date === data.today
								? 'bg-muted'
								: ''}"
						>
							<span class="block text-xs text-muted-foreground">{day.weekday}</span>
							{day.number}
						</th>
					{/each}
				</tr>
			</thead>
			<tbody data-glide onmouseleave={cellGlide.hide} onfocusout={cellGlide.hide}>
				{#each data.staff as member (member.id)}
					<tr class="border-b last:border-b-0">
						<th
							scope="row"
							class="sticky left-0 z-10 border-r bg-card px-3 py-2 text-left font-medium"
						>
							{member.name}
							{#if member.archived}
								<span class="block text-xs font-normal text-muted-foreground">Diarsipkan</span>
							{:else if member.roleTitle}
								<span class="block text-xs font-normal text-muted-foreground">
									{member.roleTitle}
								</span>
							{/if}
						</th>
						{#each days as day (day.date)}
							{@const shifts = cellShifts(member.id, day.date)}
							<td class="p-0 align-top {day.date === data.today ? 'bg-muted/50' : ''}">
								<button
									type="button"
									onclick={() => openCell(member.id, member.name, day.date)}
									onmouseenter={cellGlide.move}
									onfocus={cellGlide.move}
									aria-label={`${member.name}, ${dateLabel(day.date)}: ${shifts.length} shift`}
									class="flex min-h-11 w-full flex-col gap-1 p-1 text-left"
								>
									{#each shifts as shift (shift.id)}
										<span
											class="rounded px-1.5 py-0.5 text-xs {shift.status === 'draf'
												? 'border border-dashed border-foreground'
												: 'bg-primary text-primary-foreground'}"
										>
											<span class="block font-medium">{shift.shiftTypeName}</span>
											<span class="block">
												{clockLabel(shift.startTime)}–{clockLabel(shift.endTime)}{crossesMidnight(
													shift.startTime,
													shift.endTime
												)
													? ' (+1)'
													: ''}
											</span>
											{#if shift.status === 'draf'}<span class="block italic">draf</span>{/if}
										</span>
									{/each}
								</button>
							</td>
						{/each}
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
</ModulePage>

<Sheet.Root bind:open={sheetOpen}>
	<Sheet.Content side="right" class="w-full sm:max-w-md">
		{#if selected}
			<Sheet.Header>
				<Sheet.Title>{selected.staffName}</Sheet.Title>
				<Sheet.Description>{dateLabel(selected.date)}</Sheet.Description>
			</Sheet.Header>
			<div class="flex flex-1 flex-col gap-4 overflow-y-auto px-4 pb-4">
				{#if selectedShifts.length === 0}
					<p class="text-sm text-muted-foreground">Belum ada shift pada tanggal ini.</p>
					{#if data.shiftTypes.length === 0}
						<p class="rounded-lg border bg-muted px-3 py-2 text-sm" role="note">
							Belum ada jenis shift.
							<a class="underline underline-offset-4" href={resolve('/(app)/shift/jenis')}>
								Tambah jenis shift
							</a>
							dulu, lalu pilih di sini.
						</p>
					{/if}
				{:else}
					<ul class="flex flex-col divide-y rounded-lg border">
						{#each selectedShifts as shift (shift.id)}
							<li class="flex items-center justify-between gap-2 px-3 py-2">
								<div class="flex flex-col">
									<span class="font-medium">{shift.shiftTypeName}</span>
									<span class="text-xs text-muted-foreground">
										{clockLabel(shift.startTime)}–{clockLabel(shift.endTime)}{crossesMidnight(
											shift.startTime,
											shift.endTime
										)
											? ' (sampai besok)'
											: ''} · {shift.status === 'draf' ? 'Draf' : 'Dirilis'}
									</span>
								</div>
								{#if shift.status === 'draf'}
									<form
										method="POST"
										action="?bulan={data.month}&/removeShift"
										use:enhance={removeSubmit}
									>
										<input type="hidden" name="shiftId" value={shift.id} />
										<input type="hidden" name="version" value={shift.version} />
										<Button type="submit" variant="outline" size="sm" class="h-11">Hapus</Button>
									</form>
								{:else}
									<span class="text-xs text-muted-foreground">Hanya baca</span>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
				{#if removeMessage}
					<p
						class="rounded-lg border border-destructive/40 px-3 py-2 text-sm text-destructive"
						role="alert"
					>
						{removeMessage}
					</p>
				{/if}
				{#if data.shiftTypes.length > 0 && !data.staff.find((member) => member.id === selected?.staffId)?.archived}
					<ActionForm
						action="?/assignShift"
						submitLabel="Tambah shift"
						oncancel={() => (sheetOpen = false)}
						onsuccess={() => {}}
						class="flex flex-col gap-4 border-t pt-4 [&_[data-slot=select]]:h-11 [&_input]:h-11"
					>
						{#snippet fields()}
							<input type="hidden" name="staffId" value={selected?.staffId} />
							<input type="hidden" name="workDate" value={selected?.date} />
							<Field label="Jenis shift" id="jenis-sel">
								<Select id="jenis-sel" name="shiftTypeId" required>
									{#each data.shiftTypes as shiftType (shiftType.id)}
										<option value={shiftType.id}>
											{shiftType.name} · {clockLabel(shiftType.startTime)}–{clockLabel(
												shiftType.endTime
											)}
										</option>
									{/each}
								</Select>
							</Field>
						{/snippet}
					</ActionForm>
				{/if}
			</div>
		{/if}
	</Sheet.Content>
</Sheet.Root>

{#snippet assignAction()}
	{#if hasAssignable}
		<ActionSheet
			label="Tambah shift"
			icon={Plus}
			title="Tambah shift"
			description="Shift baru berstatus draf. Staf tidak boleh punya dua shift yang bertabrakan."
			action="?/assignShift"
			submitLabel="Simpan shift"
		>
			{#snippet fields()}
				<Field label="Staf" id="staf-tambah">
					<Select id="staf-tambah" name="staffId" required>
						{#each data.activeStaff as member (member.id)}
							<option value={member.id}>
								{member.roleTitle ? `${member.name} · ${member.roleTitle}` : member.name}
							</option>
						{/each}
					</Select>
				</Field>
				<Field label="Jenis shift" id="jenis-tambah">
					<Select id="jenis-tambah" name="shiftTypeId" required>
						{#each data.shiftTypes as shiftType (shiftType.id)}
							<option value={shiftType.id}>
								{shiftType.name} · {clockLabel(shiftType.startTime)}–{clockLabel(shiftType.endTime)}
							</option>
						{/each}
					</Select>
				</Field>
				<Field label="Tanggal" id="tanggal-tambah">
					<Input id="tanggal-tambah" name="workDate" type="date" required value={defaultDate} />
				</Field>
			{/snippet}
		</ActionSheet>
	{/if}
{/snippet}

{#snippet releaseAction()}
	{#if drafts.length > 0}
		<ActionSheet
			label="Rilis roster"
			icon={Send}
			variant="outline"
			title={`Rilis roster ${monthLabel(data.month)}?`}
			description={`${drafts.length} shift draf menjadi dirilis dan tidak bisa diubah atau dihapus lagi. Jadwal belum dikirim ke staf.`}
			action="?/releaseRoster"
			submitLabel="Rilis roster"
		>
			{#snippet fields()}
				<input type="hidden" name="month" value={data.month} />
				{#each drafts as draft (draft.id)}
					<input type="hidden" name="shiftIds" value={draft.id} />
				{/each}
			{/snippet}
		</ActionSheet>
	{/if}
{/snippet}
