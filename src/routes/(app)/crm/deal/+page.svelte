<script lang="ts">
	import { resolve } from '$app/paths';
	import ArrowRightLeft from '@lucide/svelte/icons/arrow-right-left';
	import Handshake from '@lucide/svelte/icons/handshake';
	import Plus from '@lucide/svelte/icons/plus';
	import { dealStageLabels, dealStages } from '#lib/crm/deals.js';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Input } from '#lib/components/ui/input/index.js';
	import { formatRupiah } from '#lib/format.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	const groups = $derived(
		dealStages
			.map((stage) => {
				const deals = data.deals.filter((deal) => deal.stage === stage);
				return {
					stage,
					deals,
					total: deals.reduce((sum, deal) => sum + (deal.valueIdr ?? 0), 0)
				};
			})
			.filter((group) => group.deals.length > 0)
	);
</script>

<ModulePage
	done={form?.done}
	title="Deal"
	description="Peluang penjualan yang sedang berjalan, dikelompokkan per tahap."
	emptyTitle="Belum ada deal"
	emptyDescription="Catat peluang penjualan pertamamu, atau minta agen mencatatnya."
	agentRequest={{ label: 'Minta agen mencatat deal', prompt: 'Catat deal baru: ' }}
	icon={Handshake}
	hasData={data.deals.length > 0}
>
	{#snippet actions()}
		{@render addDeal()}
	{/snippet}
	{#snippet emptyAction()}
		{@render addDeal()}
	{/snippet}

	{#each groups as group (group.stage)}
		<section class="flex flex-col gap-2">
			<h2 class="text-sm font-medium text-muted-foreground">
				{dealStageLabels[group.stage]} ({group.deals.length}){group.total > 0
					? ` · ${formatRupiah(group.total)}`
					: ''}
			</h2>
			<ul class="flex flex-col divide-y rounded-xl border bg-card">
				{#each group.deals as deal (deal.id)}
					<li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
						<div class="flex min-w-0 flex-col gap-0.5">
							<a
								class="font-medium hover:underline"
								href={resolve('/(app)/crm/deal/[id]', { id: deal.id })}
							>
								{deal.title}
							</a>
							<span class="text-xs text-muted-foreground">
								{[
									deal.contactName,
									deal.organizationName,
									deal.valueIdr === null ? null : formatRupiah(deal.valueIdr),
									deal.expectedCloseDate ? `Tutup ${deal.expectedCloseDate}` : null,
									deal.lostReason ? `Alasan: ${deal.lostReason}` : null
								]
									.filter(Boolean)
									.join(' · ') || 'Tanpa detail'}
							</span>
						</div>
						{@render moveStage(deal)}
					</li>
				{/each}
			</ul>
		</section>
	{/each}
</ModulePage>

{#snippet addDeal()}
	<ActionSheet
		label="Tambah deal"
		icon={Plus}
		title="Tambah deal"
		description="Deal baru dimulai di tahap Kualifikasi dan tercatat di Audit."
		action="?/createDeal"
		submitLabel="Simpan deal"
	>
		{#snippet fields()}
			<Field label="Judul deal" id="judul-deal">
				<Input id="judul-deal" name="title" required maxlength={120} />
			</Field>
			{#if data.contacts.length > 0}
				<Field label="Kontak (opsional)" id="kontak-deal">
					<Select id="kontak-deal" name="contactId">
						<option value="">Tanpa kontak</option>
						{#each data.contacts as contact (contact.id)}
							<option value={contact.id}>{contact.name}</option>
						{/each}
					</Select>
				</Field>
			{/if}
			{#if data.organizations.length > 0}
				<Field label="Organisasi (opsional)" id="organisasi-deal">
					<Select id="organisasi-deal" name="organizationId">
						<option value="">Tanpa organisasi</option>
						{#each data.organizations as organization (organization.id)}
							<option value={organization.id}>{organization.name}</option>
						{/each}
					</Select>
				</Field>
			{/if}
			<Field label="Nilai deal, Rp (opsional)" id="nilai-deal">
				<Input id="nilai-deal" name="valueIdr" inputmode="numeric" />
			</Field>
			<Field label="Perkiraan tutup (opsional)" id="tutup-deal">
				<Input id="tutup-deal" name="expectedCloseDate" type="date" />
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet moveStage(deal: (typeof data.deals)[number])}
	<ActionSheet
		label="Pindah tahap"
		icon={ArrowRightLeft}
		variant="ghost"
		size="sm"
		title={`Pindahkan ${deal.title}`}
		description="Perpindahan tahap tercatat di Audit."
		action="?/moveStage"
		submitLabel="Pindahkan"
	>
		{#snippet fields()}
			<input type="hidden" name="dealId" value={deal.id} />
			<input type="hidden" name="version" value={deal.version} />
			<Field label="Tahap" id={`tahap-${deal.id}`}>
				<Select id={`tahap-${deal.id}`} name="stage" value={deal.stage}>
					{#each dealStages as stage (stage)}
						<option value={stage}>{dealStageLabels[stage]}</option>
					{/each}
				</Select>
			</Field>
			<Field
				label="Alasan kalah"
				id={`alasan-${deal.id}`}
				hint="Wajib diisi bila tahap Kalah, diabaikan untuk tahap lain."
			>
				<Input id={`alasan-${deal.id}`} name="lostReason" maxlength={300} />
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}
