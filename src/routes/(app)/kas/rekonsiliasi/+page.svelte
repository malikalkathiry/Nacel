<script lang="ts">
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { SvelteURLSearchParams } from 'svelte/reactivity';
	import Check from '@lucide/svelte/icons/check';
	import CheckSquare from '@lucide/svelte/icons/check-square';
	import Plus from '@lucide/svelte/icons/plus';
	import Square from '@lucide/svelte/icons/square';
	import {
		cashReconciliationStatusClasses,
		cashReconciliationStatusLabels
	} from '#lib/cash/ledger.js';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { formatRupiah } from '#lib/format.js';
	import type { PageProps } from './$types';

	let { data, form }: PageProps = $props();

	let accountFilter = $derived(data.accountId);

	const shortDate = (value: string) =>
		new Intl.DateTimeFormat('id-ID', {
			day: 'numeric',
			month: 'short',
			year: 'numeric',
			timeZone: 'UTC'
		}).format(new Date(`${value}T00:00:00Z`));

	const hasOpenDraftForSelected = $derived(
		data.sessions.some((s) => s.accountId === accountFilter && s.status === 'draf')
	);
	const active = $derived(data.activeSession);
	const toggleAction = $derived(
		active ? `?rekening=${active.accountId}&sesi=${active.id}&/toggle` : '?/toggle'
	);
	const canComplete = $derived(Boolean(active && active.status === 'draf' && active.diffIdr === 0));

	function selectAccount(rekening: string) {
		const params = new SvelteURLSearchParams();
		if (rekening) params.set('rekening', rekening);
		const qs = params.toString();
		return goto(
			qs ? resolve(`/(app)/kas/rekonsiliasi?${qs}`) : resolve('/(app)/kas/rekonsiliasi'),
			{ reset: false }
		);
	}

	function withIdempotencyKey({ formData }: { formData: FormData }) {
		formData.set('idempotencyKey', crypto.randomUUID());
	}
</script>

{#snippet accountPicker()}
	<Select
		id="rekonsiliasi-rekening"
		class="h-11 text-base md:w-64 md:text-sm"
		aria-label="Pilih rekening"
		bind:value={accountFilter}
		onchange={() => void selectAccount(accountFilter)}
	>
		{#each data.accounts as acc (acc.id)}
			<option value={acc.id}>{acc.name}</option>
		{/each}
	</Select>
{/snippet}

<ModulePage
	done={form?.done}
	title="Rekonsiliasi manual"
	description="Cocokkan transaksi Terbit dengan saldo akhir e-statement hingga selisih tepat Rp0."
	emptyTitle={data.accounts.length === 0 ? 'Belum ada rekening kas' : 'Belum ada sesi rekonsiliasi'}
	emptyDescription={data.accounts.length === 0
		? 'Buat rekening kas atau bank terlebih dahulu sebelum memulai rekonsiliasi.'
		: 'Mulai sesi rekonsiliasi dengan memasukkan periode dan saldo akhir e-statement.'}
	icon={CheckSquare}
	hasData={data.accounts.length > 0 && (data.sessions.length > 0 || active !== null)}
>
	{#snippet actions()}
		{#if data.accounts.length > 0 && !hasOpenDraftForSelected}
			{@render startSheet()}
		{/if}
		{#if active && active.status === 'draf'}
			{@render cancelSheet(active.id)}
			{#if canComplete}
				{@render completeSheet(active.id)}
			{:else}
				<Button type="button" class="h-11" disabled title="Selisih harus Rp0 sebelum diselesaikan">
					<Check class="size-4" />
					Selesaikan rekonsiliasi
				</Button>
			{/if}
		{/if}
	{/snippet}
	{#snippet emptyAction()}
		{#if data.accounts.length > 0}
			<div class="flex flex-col items-center gap-3">
				{#if data.accounts.length > 1}
					{@render accountPicker()}
				{/if}
				{@render startSheet()}
			</div>
		{:else}
			<Button href={resolve('/(app)/kas')} class="h-11">Buat rekening kas dulu</Button>
		{/if}
	{/snippet}

	{#if data.accounts.length > 0}
		<div class="flex flex-wrap items-center gap-3">
			{@render accountPicker()}
			{#if active && active.status === 'draf' && active.diffIdr !== 0}
				<p class="text-xs text-muted-foreground">
					Centang atau lepas transaksi hingga selisih menjadi Rp0 agar tombol Selesaikan aktif.
				</p>
			{/if}
		</div>
	{/if}

	{#if active}
		<section class="flex flex-col gap-4">
			<div class="flex flex-wrap items-center justify-between gap-2">
				<div>
					<h2 class="text-base font-medium">
						{active.accountName} · {shortDate(active.periodStart)} – {shortDate(active.periodEnd)}
					</h2>
				</div>
				<span
					class="inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium {cashReconciliationStatusClasses[
						active.status as keyof typeof cashReconciliationStatusClasses
					]}"
				>
					{cashReconciliationStatusLabels[
						active.status as keyof typeof cashReconciliationStatusLabels
					] ?? active.status}
				</span>
			</div>

			<div class="grid grid-cols-2 gap-3 md:grid-cols-4">
				<div class="rounded-xl border bg-card p-3">
					<p class="text-xs text-muted-foreground">Saldo e-statement</p>
					<p class="mt-1 text-base font-semibold tabular-nums">
						{formatRupiah(active.statementEndingBalanceIdr)}
					</p>
				</div>
				<div class="rounded-xl border bg-card p-3">
					<p class="text-xs text-muted-foreground">Saldo cocok Nacel</p>
					<p class="mt-1 text-base font-semibold tabular-nums">
						{formatRupiah(active.reconciledBookBalanceIdr)}
					</p>
				</div>
				<div class="rounded-xl border bg-card p-3">
					<p class="text-xs text-muted-foreground">Selisih</p>
					<p
						class="mt-1 text-base font-semibold tabular-nums {active.diffIdr === 0
							? 'text-green-600 dark:text-green-400'
							: 'text-red-600 dark:text-red-400'}"
					>
						{formatRupiah(active.diffIdr)}
					</p>
				</div>
				<div class="rounded-xl border bg-card p-3">
					<p class="text-xs text-muted-foreground">Cocok</p>
					<p class="mt-1 text-base font-semibold tabular-nums">
						{active.checkedCount} dari {active.eligibleCount}
					</p>
				</div>
			</div>

			{#if active.items.length === 0}
				<p class="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
					Belum ada transaksi Terbit hingga tanggal {shortDate(active.periodEnd)}.
				</p>
			{:else}
				<div class="hidden overflow-x-auto rounded-xl border bg-card md:block">
					<table class="w-full text-left text-sm">
						<thead class="border-b bg-muted/40 text-xs text-muted-foreground">
							<tr>
								<th class="px-4 py-3 font-medium">Centang</th>
								<th class="px-4 py-3 font-medium">Tanggal & No.</th>
								<th class="px-4 py-3 font-medium">Keterangan</th>
								<th class="px-4 py-3 text-right font-medium">Nominal (+/-)</th>
							</tr>
						</thead>
						<tbody class="divide-y">
							{#each active.items as item (item.id)}
								<tr>
									<td class="px-4 py-2">
										{#if active.status === 'draf'}
											<form method="POST" action={toggleAction} use:enhance={withIdempotencyKey}>
												<input type="hidden" name="reconciliationId" value={active.id} />
												<input type="hidden" name="transactionId" value={item.id} />
												<input
													type="hidden"
													name="checked"
													value={item.checked ? 'false' : 'true'}
												/>
												<Button
													type="submit"
													variant={item.checked ? 'default' : 'outline'}
													size="sm"
													class="h-11"
													aria-pressed={item.checked}
												>
													{#if item.checked}
														<CheckSquare class="size-4" />
														Cocok
													{:else}
														<Square class="size-4" />
														Pilih
													{/if}
												</Button>
											</form>
										{:else}
											<span class="text-xs text-muted-foreground">
												{item.checked ? 'Cocok' : 'Tidak'}
											</span>
										{/if}
									</td>
									<td class="px-4 py-2 whitespace-nowrap">
										<div>{shortDate(item.trxDate)}</div>
										<div class="text-xs text-muted-foreground">{item.number}</div>
									</td>
									<td class="px-4 py-2">
										<div>{item.description}</div>
										<div class="text-xs text-muted-foreground">
											{item.categoryName ?? 'Tanpa kategori'}{item.externalRef
												? ` · Ref ${item.externalRef}`
												: ''}
										</div>
									</td>
									<td class="px-4 py-2 text-right font-medium whitespace-nowrap tabular-nums">
										{item.direction === 'masuk' ? '+' : '–'}
										{formatRupiah(item.amountIdr)}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>

				<ul class="flex flex-col gap-2 md:hidden">
					{#each active.items as item (item.id)}
						<li class="flex items-center justify-between gap-3 rounded-xl border bg-card p-3">
							<div class="min-w-0">
								<p class="text-sm font-medium">{item.description}</p>
								<p class="text-xs text-muted-foreground">
									{item.number} · {shortDate(item.trxDate)}
								</p>
								<p class="mt-0.5 text-sm font-semibold tabular-nums">
									{item.direction === 'masuk' ? '+' : '–'}
									{formatRupiah(item.amountIdr)}
								</p>
							</div>
							{#if active.status === 'draf'}
								<form method="POST" action={toggleAction} use:enhance={withIdempotencyKey}>
									<input type="hidden" name="reconciliationId" value={active.id} />
									<input type="hidden" name="transactionId" value={item.id} />
									<input type="hidden" name="checked" value={item.checked ? 'false' : 'true'} />
									<Button
										type="submit"
										variant={item.checked ? 'default' : 'outline'}
										size="sm"
										class="h-11 shrink-0"
										aria-pressed={item.checked}
									>
										{#if item.checked}
											<CheckSquare class="size-4" />
											Cocok
										{:else}
											<Square class="size-4" />
											Pilih
										{/if}
									</Button>
								</form>
							{/if}
						</li>
					{/each}
				</ul>
			{/if}
		</section>
	{/if}

	{#if data.sessions.length > 0}
		<section class="flex flex-col gap-2">
			<h2 class="text-sm font-medium text-muted-foreground">
				Riwayat rekonsiliasi ({data.sessions.length})
			</h2>
			<ul class="flex flex-col divide-y rounded-xl border bg-card">
				{#each data.sessions as ses (ses.id)}
					<li class="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
						<div class="min-w-0">
							<a
								href={resolve(`/(app)/kas/rekonsiliasi?rekening=${ses.accountId}&sesi=${ses.id}`)}
								class="font-medium hover:underline"
							>
								{ses.accountName} · {shortDate(ses.periodStart)} – {shortDate(ses.periodEnd)}
							</a>
							<p class="text-xs text-muted-foreground">
								Saldo e-statement {formatRupiah(ses.statementEndingBalanceIdr)}
							</p>
						</div>
						<span
							class="inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium {cashReconciliationStatusClasses[
								ses.status as keyof typeof cashReconciliationStatusClasses
							]}"
						>
							{cashReconciliationStatusLabels[
								ses.status as keyof typeof cashReconciliationStatusLabels
							] ?? ses.status}
						</span>
					</li>
				{/each}
			</ul>
		</section>
	{/if}
</ModulePage>

{#snippet startSheet()}
	<ActionSheet
		label="Mulai rekonsiliasi"
		icon={Plus}
		title="Mulai sesi rekonsiliasi"
		description="Bandingkan transaksi Terbit dengan saldo akhir rekening koran atau e-statement."
		action="?/start"
		submitLabel="Buka sesi draf"
	>
		{#snippet fields()}
			<Field label="Rekening" id="rec-acc">
				<Select
					id="rec-acc"
					name="accountId"
					value={accountFilter}
					class="text-base md:text-sm"
					required
				>
					{#each data.accounts as acc (acc.id)}
						<option value={acc.id}>{acc.name}</option>
					{/each}
				</Select>
			</Field>
			<Field label="Dari tanggal" id="rec-start">
				<Input
					id="rec-start"
					name="periodStart"
					type="date"
					value={data.monthStart}
					class="text-base md:text-sm"
					required
				/>
			</Field>
			<Field label="Sampai tanggal" id="rec-end">
				<Input
					id="rec-end"
					name="periodEnd"
					type="date"
					value={data.today}
					class="text-base md:text-sm"
					required
				/>
			</Field>
			<Field label="Saldo akhir e-statement (Rp)" id="rec-bal">
				<Input
					id="rec-bal"
					name="statementEndingBalanceIdr"
					inputmode="numeric"
					required
					class="text-base md:text-sm"
					placeholder="36210000"
				/>
			</Field>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet cancelSheet(reconciliationId: string)}
	<ActionSheet
		label="Batalkan sesi"
		variant="outline"
		title="Batalkan sesi rekonsiliasi"
		description="Draf pencocokan dihapus tanpa mengunci transaksi."
		action="?/cancel"
		submitLabel="Batalkan sesi"
	>
		{#snippet fields()}
			<input type="hidden" name="reconciliationId" value={reconciliationId} />
			<p class="text-sm text-muted-foreground">
				Kamu bisa membuka sesi baru kapan saja untuk periode ini.
			</p>
		{/snippet}
	</ActionSheet>
{/snippet}

{#snippet completeSheet(reconciliationId: string)}
	<ActionSheet
		label="Selesaikan rekonsiliasi"
		icon={Check}
		title="Selesaikan rekonsiliasi"
		description="Selisih sudah Rp0. Transaksi terpilih akan dikunci."
		action="?/complete"
		submitLabel="Selesaikan & kunci"
	>
		{#snippet fields()}
			<input type="hidden" name="reconciliationId" value={reconciliationId} />
			<p class="text-sm text-muted-foreground">
				Transaksi yang sudah ditandai terekonsiliasi tidak dapat dibatalkan lagi di buku kas.
			</p>
		{/snippet}
	</ActionSheet>
{/snippet}
