<script lang="ts">
	import Archive from '@lucide/svelte/icons/archive';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Plus from '@lucide/svelte/icons/plus';
	import UserRound from '@lucide/svelte/icons/user-round';
	import ChannelButtons from '#lib/components/contacts/ChannelButtons.svelte';
	import ChannelFields from '#lib/components/contacts/ChannelFields.svelte';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let newStaffName = $state('');
	const sameNameExists = $derived(
		newStaffName.trim() !== '' &&
			data.staff.some(
				(member) => member.name.trim().toLowerCase() === newStaffName.trim().toLowerCase()
			)
	);
</script>

<ModulePage
	done={form?.done}
	title="Staf"
	description="Orang yang bekerja di usahamu dan diberi shift. Staf bukan pengguna aplikasi."
	emptyTitle="Belum ada staf"
	emptyDescription="Tambahkan staf pertama, lalu atur shiftnya di Roster."
	icon={UserRound}
	hasData={data.staff.length > 0}
>
	{#snippet actions()}
		{@render addStaff()}
	{/snippet}
	{#snippet emptyAction()}
		{@render addStaff()}
	{/snippet}

	<ul class="flex flex-col divide-y rounded-xl border bg-card">
		{#each data.staff as member (member.id)}
			<li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
				<div class="flex min-w-0 flex-col gap-0.5">
					<span class="font-medium">{member.name}</span>
					<span class="text-xs text-muted-foreground">
						{[member.roleTitle, member.phoneE164, member.email].filter(Boolean).join(' · ') ||
							'Tanpa jabatan'}
					</span>
				</div>
				<div class="flex flex-wrap gap-1">
					<ChannelButtons channels={member.channels} name={member.name} />
					{@render editStaff(member)}
					{@render archiveStaff(member)}
				</div>
			</li>
		{/each}
	</ul>
</ModulePage>

{#snippet addStaff()}
	<ActionSheet
		label="Tambah staf"
		icon={Plus}
		title="Tambah staf"
		description="Staf yang ditambahkan bisa langsung diberi shift di Roster."
		action="?/createStaff"
		submitLabel="Simpan staf"
	>
		{#snippet fields()}
			<Field label="Nama staf" id="nama-staf">
				<Input
					id="nama-staf"
					name="name"
					required
					maxlength={120}
					aria-describedby="nama-staf-peringatan"
					oninput={(event: Event & { currentTarget: HTMLInputElement }) =>
						(newStaffName = event.currentTarget.value)}
					onfocus={(event: FocusEvent & { currentTarget: HTMLInputElement }) =>
						(newStaffName = event.currentTarget.value)}
				/>
				<p id="nama-staf-peringatan" role="status" class="text-xs text-muted-foreground">
					{#if sameNameExists}
						Sudah ada staf dengan nama ini. Isi jabatan supaya keduanya bisa dibedakan di Roster.
					{/if}
				</p>
			</Field>
			<Field label="Jabatan (opsional)" id="jabatan-staf">
				<Input id="jabatan-staf" name="roleTitle" maxlength={80} />
			</Field>
			<Field label="Nomor WhatsApp (opsional)" id="telepon-staf" hint="Contoh: 0812 3456 7890">
				<Input id="telepon-staf" name="phone" type="tel" inputmode="tel" maxlength={20} />
			</Field>
			<Field label="Email (opsional)" id="email-staf">
				<Input id="email-staf" name="email" type="email" maxlength={254} />
			</Field>
			<ChannelFields idPrefix="staf-baru" />
			<Field label="Catatan (opsional)" id="catatan-staf">
				<Textarea id="catatan-staf" name="notes" maxlength={1000} rows={3} />
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet editStaff(member: (typeof data.staff)[number])}
	<ActionSheet
		label="Ubah"
		icon={Pencil}
		variant="ghost"
		size="sm"
		title="Ubah staf"
		description="Kosongkan isian opsional untuk menghapus nilainya."
		action="?/updateStaff"
		submitLabel="Simpan perubahan"
	>
		{#snippet fields()}
			<input type="hidden" name="staffId" value={member.id} />
			<input type="hidden" name="version" value={member.version} />
			<Field label="Nama staf" id={`nama-${member.id}`}>
				<Input id={`nama-${member.id}`} name="name" required maxlength={120} value={member.name} />
			</Field>
			<Field label="Jabatan (opsional)" id={`jabatan-${member.id}`}>
				<Input
					id={`jabatan-${member.id}`}
					name="roleTitle"
					maxlength={80}
					value={member.roleTitle ?? ''}
				/>
			</Field>
			<Field label="Nomor WhatsApp (opsional)" id={`telepon-${member.id}`}>
				<Input
					id={`telepon-${member.id}`}
					name="phone"
					type="tel"
					inputmode="tel"
					maxlength={20}
					value={member.phoneE164 ?? ''}
				/>
			</Field>
			<Field label="Email (opsional)" id={`email-${member.id}`}>
				<Input
					id={`email-${member.id}`}
					name="email"
					type="email"
					maxlength={254}
					value={member.email ?? ''}
				/>
			</Field>
			<ChannelFields idPrefix={`staf-${member.id}`} channels={member.channels} />
			<Field label="Catatan (opsional)" id={`catatan-${member.id}`}>
				<Textarea
					id={`catatan-${member.id}`}
					name="notes"
					maxlength={1000}
					rows={3}
					value={member.notes ?? ''}
				/>
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet archiveStaff(member: (typeof data.staff)[number])}
	<ActionSheet
		label="Arsipkan"
		icon={Archive}
		variant="ghost"
		size="sm"
		title={`Arsipkan ${member.roleTitle ? `${member.name} (${member.roleTitle})` : member.name}?`}
		description="Staf disembunyikan dari daftar dan tidak bisa diberi shift baru. Semuanya tercatat di Audit."
		action="?/archiveStaff"
		submitLabel="Arsipkan staf"
	>
		{#snippet fields()}
			<input type="hidden" name="staffId" value={member.id} />
			<input type="hidden" name="version" value={member.version} />
		{/snippet}
	</ActionSheet>
{/snippet}
