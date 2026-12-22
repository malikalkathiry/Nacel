<script lang="ts">
	import ArrowRightLeft from '@lucide/svelte/icons/arrow-right-left';
	import Plus from '@lucide/svelte/icons/plus';
	import Target from '@lucide/svelte/icons/target';
	import UserCheck from '@lucide/svelte/icons/user-check';
	import { leadStatuses, leadStatusLabels } from '#lib/crm/leads.js';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import DesignServiceIcon from '#lib/components/koneksi/DesignServiceIcon.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Textarea } from '#lib/components/ui/textarea/index.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const groups = $derived(
		leadStatuses
			.map((status) => ({
				status,
				leads: data.leads.filter((lead) => lead.status === status)
			}))
			.filter((group) => group.leads.length > 0)
	);
</script>

<ModulePage
	done={form?.done}
	title="Lead"
	description="Calon pelanggan yang belum menjadi kontak. Jadikan kontak setelah mereka tertarik."
	emptyTitle="Belum ada lead"
	emptyDescription="Catat calon pelanggan pertamamu, atau minta agen mencatatnya."
	agentRequest={{ label: 'Minta agen mencatat lead', prompt: 'Catat lead baru: ' }}
	icon={Target}
	hasData={data.leads.length > 0}
>
	{#snippet actions()}
		{@render addLead()}
	{/snippet}
	{#snippet emptyAction()}
		{@render addLead()}
	{/snippet}

	{#each groups as group (group.status)}
		<section class="flex flex-col gap-2">
			<h2 class="text-sm font-medium text-muted-foreground">
				{leadStatusLabels[group.status]} ({group.leads.length})
			</h2>
			<ul class="flex flex-col divide-y rounded-xl border bg-card">
				{#each group.leads as lead (lead.id)}
					<li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
						<div class="flex min-w-0 flex-col gap-0.5">
							<span class="font-medium">{lead.name}</span>
							<span class="text-xs text-muted-foreground">
								{[lead.businessName, lead.phoneE164, lead.email, lead.source]
									.filter(Boolean)
									.join(' · ') || 'Tanpa detail'}
							</span>
						</div>
						<div class="flex flex-wrap gap-1">
							{#if lead.phoneE164}
								{@const waDigits = lead.phoneE164.replace(/\D/g, '')}
								<Button
									href={`https://wa.me/${waDigits}`}
									target="_blank"
									rel="noopener noreferrer"
									variant="ghost"
									size="sm"
									class="h-11"
								>
									<DesignServiceIcon service="whatsapp" class="size-4" />
									Chat WA
								</Button>
							{/if}
							{@render changeStatus(lead)}
							{@render convertLead(lead)}
						</div>
					</li>
				{/each}
			</ul>
		</section>
	{/each}
</ModulePage>

{#snippet addLead()}
	<ActionSheet
		label="Tambah lead"
		icon={Plus}
		title="Tambah lead"
		description="Lead baru berstatus Baru dan tercatat di Audit."
		action="?/createLead"
		submitLabel="Simpan lead"
	>
		{#snippet fields()}
			<Field label="Nama" id="nama-lead">
				<Input id="nama-lead" name="name" required maxlength={120} />
			</Field>
			<Field label="Nama usaha (opsional)" id="usaha-lead">
				<Input id="usaha-lead" name="businessName" maxlength={120} />
			</Field>
			<Field label="Nomor WhatsApp (opsional)" id="telepon-lead" hint="Contoh: 0812 3456 7890">
				<Input id="telepon-lead" name="phone" type="tel" />
			</Field>
			<Field label="Email (opsional)" id="email-lead">
				<Input id="email-lead" name="email" type="email" maxlength={254} />
			</Field>
			<Field label="Sumber (opsional)" id="sumber-lead" hint="Contoh: Instagram, pameran.">
				<Input id="sumber-lead" name="source" maxlength={80} />
			</Field>
			<Field label="Catatan (opsional)" id="catatan-lead">
				<Textarea id="catatan-lead" name="notes" maxlength={1000} rows={3} />
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet changeStatus(lead: (typeof data.leads)[number])}
	<ActionSheet
		label="Status"
		icon={ArrowRightLeft}
		variant="ghost"
		size="sm"
		title={`Status ${lead.name}`}
		description="Perubahan status tercatat di Audit."
		action="?/setStatus"
		submitLabel="Simpan status"
	>
		{#snippet fields()}
			<input type="hidden" name="leadId" value={lead.id} />
			<input type="hidden" name="version" value={lead.version} />
			<Field label="Status" id={`status-${lead.id}`}>
				<Select id={`status-${lead.id}`} name="status" value={lead.status}>
					{#each leadStatuses as status (status)}
						<option value={status}>{leadStatusLabels[status]}</option>
					{/each}
				</Select>
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet convertLead(lead: (typeof data.leads)[number])}
	<ActionSheet
		label="Jadikan kontak"
		icon={UserCheck}
		variant="ghost"
		size="sm"
		title={`Jadikan ${lead.name} kontak?`}
		description="Data lead disalin menjadi kontak baru. Lead ini keluar dari daftar. Isi judul deal bila ingin sekalian membuat deal."
		action="?/convertLead"
		submitLabel="Jadikan kontak"
	>
		{#snippet fields()}
			<input type="hidden" name="leadId" value={lead.id} />
			<input type="hidden" name="version" value={lead.version} />
			<Field label="Judul deal (opsional)" id={`deal-judul-${lead.id}`}>
				<Input id={`deal-judul-${lead.id}`} name="dealTitle" maxlength={120} />
			</Field>
			<Field label="Nilai deal, Rp (opsional)" id={`deal-nilai-${lead.id}`}>
				<Input id={`deal-nilai-${lead.id}`} name="dealValueIdr" inputmode="numeric" />
			</Field>
			<Field label="Perkiraan tutup (opsional)" id={`deal-tutup-${lead.id}`}>
				<Input id={`deal-tutup-${lead.id}`} name="dealExpectedCloseDate" type="date" />
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}
