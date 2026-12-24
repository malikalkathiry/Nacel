<script lang="ts">
	import { resolve } from '$app/paths';
	import Archive from '@lucide/svelte/icons/archive';
	import ArchiveRestore from '@lucide/svelte/icons/archive-arrow-up';
	import Pencil from '@lucide/svelte/icons/pencil';
	import Plus from '@lucide/svelte/icons/plus';
	import Search from '@lucide/svelte/icons/search';
	import Users from '@lucide/svelte/icons/users';
	import ChannelButtons from '#lib/components/contacts/ChannelButtons.svelte';
	import ChannelFields from '#lib/components/contacts/ChannelFields.svelte';
	import SourceSelect from '#lib/components/contacts/SourceSelect.svelte';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import { channelKindLabels, sourceLabel } from '#lib/contact-channels.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();
</script>

<ModulePage
	done={form?.done}
	title="Kontak"
	description="Orang dan usaha yang membeli atau akan membeli darimu."
	emptyTitle="Belum ada kontak"
	emptyDescription="Tambahkan kontak pertamamu, atau minta agen mencatatnya."
	agentRequest={{ label: 'Minta agen mencatat kontak', prompt: 'Catat kontak baru: ' }}
	icon={Users}
	hasData={data.contacts.length > 0 ||
		data.query !== '' ||
		data.tag !== '' ||
		data.archived ||
		data.archivedCount > 0}
>
	{#snippet actions()}
		{@render addContact()}
	{/snippet}
	{#snippet emptyAction()}
		{@render addContact()}
	{/snippet}

	<form method="GET" class="flex gap-2" role="search">
		{#if data.archived}<input type="hidden" name="arsip" value="1" />{/if}
		{#if data.tag}<input type="hidden" name="tag" value={data.tag} />{/if}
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

	{#if data.allTags.length > 0}
		<nav class="flex flex-wrap items-center gap-1.5" aria-label="Filter tag">
			<Button
				variant={data.tag ? 'outline' : 'default'}
				size="sm"
				class="h-9 rounded-full"
				href={resolve('/(app)/crm')}
			>
				Semua
			</Button>
			{#each data.allTags as tag (tag.name)}
				<Button
					variant={data.tag.toLowerCase() === tag.name.toLowerCase() ? 'default' : 'outline'}
					size="sm"
					class="h-9 rounded-full"
					href={`${resolve('/(app)/crm')}?tag=${encodeURIComponent(tag.name)}`}
				>
					{tag.name} ({tag.total})
				</Button>
			{/each}
		</nav>
	{/if}

	<section class="flex flex-col gap-2">
		<div class="flex flex-wrap items-center justify-between gap-2">
			<h2 class="text-sm font-medium text-muted-foreground">
				{data.archived ? 'Kontak diarsipkan' : 'Kontak'} ({data.contacts.length})
			</h2>
			{#if data.archived}
				<Button variant="ghost" size="sm" class="h-11" href={resolve('/(app)/crm')}>
					Kembali ke kontak aktif
				</Button>
			{:else if data.archivedCount > 0}
				<Button variant="ghost" size="sm" class="h-11" href={`${resolve('/(app)/crm')}?arsip=1`}>
					Lihat arsip ({data.archivedCount})
				</Button>
			{/if}
		</div>
		{#if data.contacts.length === 0}
			<p class="rounded-xl border border-dashed bg-card px-4 py-6 text-sm text-muted-foreground">
				{#if data.query}
					Tidak ada kontak yang cocok dengan "{data.query}".
					<Button
						variant="link"
						class="h-11 px-1"
						href={`${resolve('/(app)/crm')}${data.archived ? '?arsip=1' : ''}`}
					>
						Hapus pencarian
					</Button>
				{:else if data.tag}
					Tidak ada kontak dengan tag "{data.tag}".
				{:else if data.archived}
					Tidak ada kontak yang diarsipkan.
				{:else}
					Semua kontak sudah diarsipkan. Buka arsip untuk mengembalikannya.
				{/if}
			</p>
		{:else}
			<ul class="flex flex-col divide-y rounded-xl border bg-card">
				{#each data.contacts as contact (contact.id)}
					<li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
						<div class="flex min-w-0 flex-col gap-0.5">
							<a
								class="font-medium hover:underline"
								href={resolve('/(app)/crm/kontak/[id]', { id: contact.id })}
							>
								{contact.name}
							</a>
							<span class="text-xs text-muted-foreground">
								{[
									...(data.tags[contact.id] ?? []).map((name) => `#${name}`),
									contact.businessName,
									contact.organizationName,
									contact.phoneE164,
									contact.email,
									sourceLabel(contact.source),
									...contact.channels
										.filter((channel) => !channel.verified)
										.map(
											(channel) =>
												`${channelKindLabels[channel.kind]} ${channel.value} (perlu dicek)`
										)
								]
									.filter(Boolean)
									.join(' · ') || 'Tanpa detail'}
							</span>
						</div>
						<div class="flex flex-wrap gap-1">
							<ChannelButtons channels={contact.channels} name={contact.name} />
							{#if data.archived}
								{@render restoreContact(contact)}
							{:else}
								{@render editContact(contact)}
								{@render archiveContact(contact)}
							{/if}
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
			<ChannelFields idPrefix="kontak-baru" />
			<SourceSelect id="sumber-kontak" />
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
			<ChannelFields idPrefix={`kontak-${contact.id}`} channels={contact.channels} />
			<SourceSelect id={`sumber-${contact.id}`} value={contact.source} />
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

{#snippet restoreContact(contact: (typeof data.contacts)[number])}
	<ActionSheet
		label="Kembalikan"
		icon={ArchiveRestore}
		variant="ghost"
		size="sm"
		title={`Kembalikan ${contact.name}?`}
		description="Kontak muncul lagi di daftar dan bisa dipilih di deal dan pesanan. Tercatat di Audit."
		action="?/restoreContact"
		submitLabel="Kembalikan kontak"
	>
		{#snippet fields()}
			<input type="hidden" name="contactId" value={contact.id} />
			<input type="hidden" name="version" value={contact.version} />
		{/snippet}
	</ActionSheet>
{/snippet}
