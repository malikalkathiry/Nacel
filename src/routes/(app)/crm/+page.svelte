<script lang="ts">
	import Plus from '@lucide/svelte/icons/plus';
	import Users from '@lucide/svelte/icons/users';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<ModulePage
	title="Kontak"
	description="Orang dan usaha yang membeli atau akan membeli darimu."
	emptyTitle="Belum ada kontak"
	emptyDescription="Tambahkan kontak pertamamu, atau minta agen mencatatnya."
	agentRequest={{ label: 'Minta agen mencatat kontak', prompt: 'Catat kontak baru: ' }}
	icon={Users}
	hasData={data.contacts.length > 0}
>
	{#snippet actions()}
		{@render addContact()}
	{/snippet}
	{#snippet emptyAction()}
		{@render addContact()}
	{/snippet}

	<SavedNotice done={form?.done} />

	<section class="flex flex-col gap-2">
		<h2 class="text-sm font-medium text-muted-foreground">Kontak ({data.contacts.length})</h2>
		{#if data.contacts.length === 0}
			<p class="rounded-xl border border-dashed bg-card px-4 py-6 text-sm text-muted-foreground">
				Belum ada kontak.
			</p>
		{:else}
			<ul class="flex flex-col divide-y rounded-xl border bg-card">
				{#each data.contacts as contact (contact.id)}
					<li class="flex flex-col gap-0.5 px-4 py-3">
						<span class="font-medium">{contact.name}</span>
						<span class="text-xs text-muted-foreground">
							{[contact.businessName, contact.organizationName, contact.phoneE164, contact.email]
								.filter(Boolean)
								.join(' · ') || 'Tanpa detail'}
						</span>
					</li>
				{/each}
			</ul>
		{/if}
	</section>
</ModulePage>

{#snippet addContact()}
	<ActionSheet
		label="Tambah kontak"
		icon={Plus}
		title="Tambah kontak"
		description="Kontak baru tercatat di Audit."
		action="?/createContact"
		submitLabel="Simpan kontak"
	>
		{#snippet fields()}
			<Field label="Nama" id="nama-kontak">
				<Input id="nama-kontak" name="name" required maxlength={120} />
			</Field>
			<Field label="Nama usaha (opsional)" id="usaha-kontak">
				<Input id="usaha-kontak" name="businessName" maxlength={120} />
			</Field>
			<Field label="Nomor WhatsApp (opsional)" id="telepon-kontak" hint="Contoh: 0812 3456 7890">
				<Input id="telepon-kontak" name="phone" type="tel" />
			</Field>
			<Field label="Email (opsional)" id="email-kontak">
				<Input id="email-kontak" name="email" type="email" maxlength={254} />
			</Field>
			<Field label="Sumber (opsional)" id="sumber-kontak" hint="Contoh: Instagram, rekomendasi.">
				<Input id="sumber-kontak" name="source" maxlength={80} />
			</Field>
			{#if data.organizations.length > 0}
				<Field label="Organisasi (opsional)" id="organisasi-kontak">
					<Select id="organisasi-kontak" name="organizationId">
						<option value="">Tanpa organisasi</option>
						{#each data.organizations as organization (organization.id)}
							<option value={organization.id}>{organization.name}</option>
						{/each}
					</Select>
				</Field>
			{/if}
			<Field label="Catatan (opsional)" id="catatan-kontak">
				<Textarea id="catatan-kontak" name="notes" maxlength={1000} rows={3} />
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}
