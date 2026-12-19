<script lang="ts">
	import Building2 from '@lucide/svelte/icons/building-2';
	import Archive from '@lucide/svelte/icons/archive';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Plus from '@lucide/svelte/icons/plus';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<ModulePage
	title="Organisasi"
	description="Toko atau perusahaan pelanggan yang mengelompokkan kontak."
	emptyTitle="Belum ada organisasi"
	emptyDescription="Tambahkan organisasi pertama, lalu kaitkan kontak ke dalamnya."
	icon={Building2}
	hasData={data.organizations.length > 0}
>
	{#snippet actions()}
		{@render addOrganization()}
	{/snippet}
	{#snippet emptyAction()}
		{@render addOrganization()}
	{/snippet}

	<SavedNotice done={form?.done} />

	<ul class="flex flex-col divide-y rounded-xl border bg-card">
		{#each data.organizations as organization (organization.id)}
			<li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
				<div class="flex min-w-0 flex-col gap-0.5">
					<span class="font-medium">{organization.name}</span>
					<span class="text-xs text-muted-foreground">
						{[organization.industry, organization.website, `${organization.contactCount} kontak`]
							.filter(Boolean)
							.join(' · ')}
					</span>
				</div>
				<div class="flex gap-1">
					{@render editOrganization(organization)}
					{@render archiveOrganization(organization)}
				</div>
			</li>
		{/each}
	</ul>
</ModulePage>

{#snippet addOrganization()}
	<ActionSheet
		label="Tambah organisasi"
		icon={Plus}
		title="Tambah organisasi"
		description="Organisasi mengelompokkan kontak, misalnya toko atau perusahaan pelanggan."
		action="?/createOrganization"
		submitLabel="Simpan organisasi"
	>
		{#snippet fields()}
			<Field label="Nama organisasi" id="nama-organisasi">
				<Input id="nama-organisasi" name="name" required maxlength={120} />
			</Field>
			<Field label="Bidang usaha (opsional)" id="bidang-organisasi">
				<Input id="bidang-organisasi" name="industry" maxlength={80} />
			</Field>
			<Field label="Situs web (opsional)" id="web-organisasi">
				<Input id="web-organisasi" name="website" maxlength={200} />
			</Field>
			<Field label="Catatan (opsional)" id="catatan-organisasi">
				<Textarea id="catatan-organisasi" name="notes" maxlength={1000} rows={3} />
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet editOrganization(organization: (typeof data.organizations)[number])}
	<ActionSheet
		label="Ubah"
		icon={Pencil}
		variant="ghost"
		size="sm"
		title="Ubah organisasi"
		description="Kosongkan isian opsional untuk menghapus nilainya."
		action="?/updateOrganization"
		submitLabel="Simpan perubahan"
	>
		{#snippet fields()}
			<input type="hidden" name="organizationId" value={organization.id} />
			<input type="hidden" name="version" value={organization.version} />
			<Field label="Nama organisasi" id={`nama-${organization.id}`}>
				<Input
					id={`nama-${organization.id}`}
					name="name"
					required
					maxlength={120}
					value={organization.name}
				/>
			</Field>
			<Field label="Bidang usaha (opsional)" id={`bidang-${organization.id}`}>
				<Input
					id={`bidang-${organization.id}`}
					name="industry"
					maxlength={80}
					value={organization.industry ?? ''}
				/>
			</Field>
			<Field label="Situs web (opsional)" id={`web-${organization.id}`}>
				<Input
					id={`web-${organization.id}`}
					name="website"
					maxlength={200}
					value={organization.website ?? ''}
				/>
			</Field>
			<Field label="Catatan (opsional)" id={`catatan-${organization.id}`}>
				<Textarea
					id={`catatan-${organization.id}`}
					name="notes"
					maxlength={1000}
					rows={3}
					value={organization.notes ?? ''}
				/>
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet archiveOrganization(organization: (typeof data.organizations)[number])}
	<ActionSheet
		label="Arsipkan"
		icon={Archive}
		variant="ghost"
		size="sm"
		title={`Arsipkan ${organization.name}?`}
		description="Organisasi disembunyikan dari daftar. Kontaknya tetap ada, dan semuanya tercatat di Audit."
		action="?/archiveOrganization"
		submitLabel="Arsipkan organisasi"
	>
		{#snippet fields()}
			<input type="hidden" name="organizationId" value={organization.id} />
			<input type="hidden" name="version" value={organization.version} />
		{/snippet}
	</ActionSheet>
{/snippet}
