<script lang="ts">
	import Building2 from '@lucide/svelte/icons/building-2';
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
			<li class="flex flex-col gap-0.5 px-4 py-3">
				<span class="font-medium">{organization.name}</span>
				<span class="text-xs text-muted-foreground">
					{[organization.industry, organization.website].filter(Boolean).join(' · ') ||
						'Tanpa detail'}
				</span>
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
