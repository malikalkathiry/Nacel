<script lang="ts">
	import Archive from '@lucide/svelte/icons/archive';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Plus from '@lucide/svelte/icons/plus';
	import Search from '@lucide/svelte/icons/search';
	import Users from '@lucide/svelte/icons/users';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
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
	hasData={data.contacts.length > 0 || data.query !== ''}
>
	{#snippet actions()}
		{@render addContact()}
	{/snippet}
	{#snippet emptyAction()}
		{@render addContact()}
	{/snippet}

	<SavedNotice done={form?.done} />

	<form method="GET" class="flex gap-2" role="search">
		<Input
			name="q"
			type="search"
			value={data.query}
			maxlength={80}
			placeholder="Cari nama, usaha, nomor, atau email"
			aria-label="Cari kontak"
			class="h-11"
		/>
		<Button type="submit" variant="outline" class="h-11">
			<Search class="size-4" />
			Cari
		</Button>
	</form>

	<section class="flex flex-col gap-2">
		<h2 class="text-sm font-medium text-muted-foreground">Kontak ({data.contacts.length})</h2>
		{#if data.contacts.length === 0}
			<p class="rounded-xl border border-dashed bg-card px-4 py-6 text-sm text-muted-foreground">
				Tidak ada kontak yang cocok dengan "{data.query}".
			</p>
		{:else}
			<ul class="flex flex-col divide-y rounded-xl border bg-card">
				{#each data.contacts as contact (contact.id)}
					<li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
						<div class="flex min-w-0 flex-col gap-0.5">
							<span class="font-medium">{contact.name}</span>
							<span class="text-xs text-muted-foreground">
								{[contact.businessName, contact.organizationName, contact.phoneE164, contact.email]
									.filter(Boolean)
									.join(' · ') || 'Tanpa detail'}
							</span>
						</div>
						<div class="flex gap-1">
							{@render editContact(contact)}
							{@render archiveContact(contact)}
						</div>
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

{#snippet editContact(contact: (typeof data.contacts)[number])}
	<ActionSheet
		label="Ubah"
		icon={Pencil}
		variant="ghost"
		size="sm"
		title="Ubah kontak"
		description="Kosongkan isian opsional untuk menghapus nilainya."
		action="?/updateContact"
		submitLabel="Simpan perubahan"
	>
		{#snippet fields()}
			<input type="hidden" name="contactId" value={contact.id} />
			<input type="hidden" name="version" value={contact.version} />
			<Field label="Nama" id={`nama-${contact.id}`}>
				<Input
					id={`nama-${contact.id}`}
					name="name"
					required
					maxlength={120}
					value={contact.name}
				/>
			</Field>
			<Field label="Nama usaha (opsional)" id={`usaha-${contact.id}`}>
				<Input
					id={`usaha-${contact.id}`}
					name="businessName"
					maxlength={120}
					value={contact.businessName ?? ''}
				/>
			</Field>
			<Field label="Nomor WhatsApp (opsional)" id={`telepon-${contact.id}`}>
				<Input
					id={`telepon-${contact.id}`}
					name="phone"
					type="tel"
					value={contact.phoneE164 ?? ''}
				/>
			</Field>
			<Field label="Email (opsional)" id={`email-${contact.id}`}>
				<Input
					id={`email-${contact.id}`}
					name="email"
					type="email"
					maxlength={254}
					value={contact.email ?? ''}
				/>
			</Field>
			<Field label="Sumber (opsional)" id={`sumber-${contact.id}`}>
				<Input
					id={`sumber-${contact.id}`}
					name="source"
					maxlength={80}
					value={contact.source ?? ''}
				/>
			</Field>
			{#if data.organizations.length > 0 || contact.organizationId}
				<Field label="Organisasi (opsional)" id={`organisasi-${contact.id}`}>
					<Select
						id={`organisasi-${contact.id}`}
						name="organizationId"
						value={contact.organizationId ?? ''}
					>
						<option value="">Tanpa organisasi</option>
						{#if contact.organizationId && !data.organizations.some((organization) => organization.id === contact.organizationId)}
							<option value={contact.organizationId}>
								{contact.organizationName} (diarsipkan)
							</option>
						{/if}
						{#each data.organizations as organization (organization.id)}
							<option value={organization.id}>{organization.name}</option>
						{/each}
					</Select>
				</Field>
			{/if}
			<Field label="Catatan (opsional)" id={`catatan-${contact.id}`}>
				<Textarea
					id={`catatan-${contact.id}`}
					name="notes"
					maxlength={1000}
					rows={3}
					value={contact.notes ?? ''}
				/>
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet archiveContact(contact: (typeof data.contacts)[number])}
	<ActionSheet
		label="Arsipkan"
		icon={Archive}
		variant="ghost"
		size="sm"
		title={`Arsipkan ${contact.name}?`}
		description="Kontak disembunyikan dari daftar. Datanya tetap tersimpan dan tercatat di Audit."
		action="?/archiveContact"
		submitLabel="Arsipkan kontak"
	>
		{#snippet fields()}
			<input type="hidden" name="contactId" value={contact.id} />
			<input type="hidden" name="version" value={contact.version} />
		{/snippet}
	</ActionSheet>
{/snippet}
