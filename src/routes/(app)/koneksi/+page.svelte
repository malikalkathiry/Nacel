<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import Landmark from '@lucide/svelte/icons/landmark';
	import Mail from '@lucide/svelte/icons/mail';
	import Megaphone from '@lucide/svelte/icons/megaphone';
	import Plug from '@lucide/svelte/icons/plug';
	import Plus from '@lucide/svelte/icons/plus';
	import Server from '@lucide/svelte/icons/server';
	import ShieldAlert from '@lucide/svelte/icons/shield-alert';
	import Store from '@lucide/svelte/icons/store';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import ModulePage from '#lib/components/shell/ModulePage.svelte';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Separator } from '#lib/components/ui/separator/index.js';
	import {
		connectorStatusClasses,
		connectorStatusLabels,
		hermesStateClasses,
		hermesStateLabels,
		workerStateClasses,
		workerStateLabels
	} from '#lib/connections/connectors.js';
	import { dateLabel, formatDateTime } from '#lib/format.js';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let selectedAccountId = $derived(data.cashAccounts[0]?.id ?? '');
	let senderFilterInput = $state('');
	let mailboxHintInput = $state('');
	let effectiveFromInput = $derived(data.today);

	const doneMessage = $derived(form && 'done' in form ? form.done : undefined);
	const errorMessage = $derived(form && 'message' in form ? form.message : undefined);

	const withKey = () => {
		return ({ formData }: { formData: FormData }) => {
			formData.set('idempotencyKey', crypto.randomUUID());
			return async ({ update }: { update: () => Promise<void> }) => {
				await update();
			};
		};
	};
</script>

{#snippet emailRuleFields(
	accountVal: string,
	senderVal: string,
	mailboxVal: string,
	dateVal: string,
	lockAccount = false
)}
	{#if data.cashAccounts.length === 0}
		<p class="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">
			Belum ada rekening aktif. Tambahkan rekening kas atau bank di menu
			<a href={resolve('/(app)/kas')} class="underline underline-offset-4">Kas</a> terlebih dulu.
		</p>
	{:else}
		<Field label="Rekening kas atau bank" id="conn-account">
			{#if lockAccount}
				<input type="hidden" name="cashAccountId" value={accountVal} />
				<Select id="conn-account" name="cashAccountIdDisabled" value={accountVal} disabled>
					{#each data.cashAccounts as acc (acc.id)}
						<option value={acc.id}>
							{acc.name}{acc.accountNumberLast4 ? ` · ${acc.accountNumberLast4}` : ''}
						</option>
					{/each}
				</Select>
			{:else}
				<Select id="conn-account" name="cashAccountId" bind:value={selectedAccountId} required>
					{#each data.cashAccounts as acc (acc.id)}
						<option value={acc.id}>
							{acc.name}{acc.accountNumberLast4 ? ` · ${acc.accountNumberLast4}` : ''}
						</option>
					{/each}
				</Select>
			{/if}
		</Field>
		<Field
			label="Pengirim resmi yang diizinkan"
			id="conn-sender"
			hint="Alamat email atau domain pengirim resmi dari bank, misalnya @bca.co.id atau notifikasi@bca.co.id"
		>
			{#if lockAccount}
				<Input
					id="conn-sender"
					name="senderFilter"
					value={senderVal}
					placeholder="@bca.co.id"
					class="h-11 text-base md:text-sm"
					required
				/>
			{:else}
				<Input
					id="conn-sender"
					name="senderFilter"
					bind:value={senderFilterInput}
					placeholder="@bca.co.id"
					class="h-11 text-base md:text-sm"
					required
				/>
			{/if}
		</Field>
		<Field
			label="Alamat tujuan / label kotak masuk (opsional)"
			id="conn-mailbox"
			hint="Hanya label non-rahasia, bukan kata sandi atau token."
		>
			{#if lockAccount}
				<Input
					id="conn-mailbox"
					name="mailboxHint"
					value={mailboxVal}
					placeholder="Mutasi BCA Toko"
					class="h-11 text-base md:text-sm"
				/>
			{:else}
				<Input
					id="conn-mailbox"
					name="mailboxHint"
					bind:value={mailboxHintInput}
					placeholder="Mutasi BCA Toko"
					class="h-11 text-base md:text-sm"
				/>
			{/if}
		</Field>
		<Field label="Mulai tanggal" id="conn-effective">
			{#if lockAccount}
				<Input
					id="conn-effective"
					type="date"
					name="effectiveFrom"
					value={dateVal}
					class="h-11 text-base md:text-sm"
					required
				/>
			{:else}
				<Input
					id="conn-effective"
					type="date"
					name="effectiveFrom"
					bind:value={effectiveFromInput}
					class="h-11 text-base md:text-sm"
					required
				/>
			{/if}
		</Field>
		<div class="rounded-lg border bg-muted/40 p-3 text-xs text-muted-foreground">
			<p class="font-medium text-foreground">Batasan pembaca email mutasi</p>
			<ul class="mt-1 list-disc space-y-1 pl-4">
				<li>Hanya membaca notifikasi masuk; tidak pernah mengirim email atau memindahkan uang.</li>
				<li>Transaksi yang terbaca selalu masuk ke Draf Belum dikategorikan.</li>
				<li>Isi email tidak pernah diperlakukan sebagai perintah agen.</li>
			</ul>
		</div>
	{/if}
{/snippet}

{#snippet configureButton()}
	<ActionSheet
		label="Atur email mutasi bank"
		icon={Plus}
		title="Mutasi dari email"
		description="Simpan aturan pengirim notifikasi resmi per rekening tanpa menyimpan kata sandi atau kunci API."
		action="?/configureBankEmail"
		submitLabel="Simpan aturan"
	>
		{#snippet fields()}
			{@render emailRuleFields(
				selectedAccountId,
				senderFilterInput,
				mailboxHintInput,
				effectiveFromInput
			)}
		{/snippet}
	</ActionSheet>
{/snippet}

<ModulePage
	title="Koneksi"
	description="Sambungkan layanan agen, jalur mutasi kas, marketplace, dan media sosial."
	emptyTitle="Belum ada koneksi"
	emptyDescription="Koneksi yang kamu aktifkan akan tampil di sini."
	icon={Plug}
	hasData={true}
>
	{#snippet actions()}
		{@render configureButton()}
	{/snippet}

	<div class="flex flex-col gap-4">
		<div
			class="flex items-start gap-3 rounded-xl border bg-muted/40 p-4 text-sm text-muted-foreground"
			role="note"
		>
			<ShieldAlert class="mt-0.5 size-5 shrink-0 text-foreground" />
			<p>
				Rahasia dan kunci API tidak disimpan atau ditampilkan di halaman ini. Isi email dan pesan
				luar tidak pernah diperlakukan sebagai perintah agen.
			</p>
		</div>

		<SavedNotice done={doneMessage} />

		{#if errorMessage}
			<p
				class="rounded-lg border border-destructive/40 px-4 py-3 text-sm text-destructive"
				role="alert"
			>
				{errorMessage}
			</p>
		{/if}

		<div class="grid gap-4 md:grid-cols-2">
			<section class="flex flex-col gap-3 rounded-xl border bg-card p-5">
				<div class="flex items-center gap-2">
					<Server class="size-5 text-muted-foreground" />
					<h2 class="text-base font-semibold">Layanan Agen &amp; Worker</h2>
				</div>
				<Separator />
				<div class="flex flex-col gap-3 text-sm">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex flex-col gap-0.5">
							<span class="font-medium">Worker antrean</span>
							<span class="text-xs text-muted-foreground">
								{#if data.health.lastSeenAt}
									Terakhir terlihat {formatDateTime(data.health.lastSeenAt)}
									{data.health.ageSeconds !== null ? ` (${data.health.ageSeconds} dtk lalu)` : ''}
								{:else}
									Belum ada detak jantung dari worker
								{/if}
							</span>
						</div>
						<span
							class="rounded-full px-2.5 py-1 text-xs font-medium {workerStateClasses[
								data.health.workerState
							]}"
						>
							{workerStateLabels[data.health.workerState]}
						</span>
					</div>

					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex flex-col gap-0.5">
							<span class="font-medium">Hermes &amp; model</span>
							<span class="text-xs text-muted-foreground">
								{#if data.health.agentPaused}
									Agen sedang dijeda oleh operator
								{:else if data.health.circuitSeconds > 0}
									Pemutus sirkuit aktif ({data.health.circuitSeconds} dtk)
								{:else if data.health.hermesCheckedAt}
									Diperiksa {formatDateTime(data.health.hermesCheckedAt)}
								{:else}
									Menunggu eksekusi pertama
								{/if}
							</span>
						</div>
						<span
							class="rounded-full px-2.5 py-1 text-xs font-medium {hermesStateClasses[
								data.health.hermesState
							]}"
						>
							{hermesStateLabels[data.health.hermesState]}
						</span>
					</div>

					{#if data.health.workerState !== 'aktif'}
						<p class="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
							Stok, PO, Penjualan, Kas, Persetujuan, dan Audit tetap berfungsi normal walaupun
							worker/Hermes sedang tidak aktif.
						</p>
					{/if}
				</div>
			</section>

			<section class="flex flex-col gap-3 rounded-xl border bg-card p-5">
				<div class="flex items-center gap-2">
					<Landmark class="size-5 text-muted-foreground" />
					<h2 class="text-base font-semibold">Bank &amp; mutasi</h2>
				</div>
				<Separator />
				<div class="flex flex-col gap-3 text-sm">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex flex-col gap-0.5">
							<div class="flex items-center gap-2">
								<span class="font-medium">Impor e-statement CSV/TSV</span>
								<span
									class="rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800 dark:bg-green-950 dark:text-green-200"
								>
									Aktif
								</span>
							</div>
							<span class="text-xs text-muted-foreground">
								{#if data.latestCashImport}
									Terakhir: {data.latestCashImport.fileName} ({data.latestCashImport.importedCount}
									baris)
								{:else}
									Unggah mutasi dari menu Impor Kas
								{/if}
							</span>
						</div>
						<Button variant="outline" href={resolve('/(app)/kas/impor')} class="h-11">
							Buka Impor Kas
							<ArrowRight class="size-4" />
						</Button>
					</div>

					<Separator />

					<div class="flex flex-col gap-2">
						<div class="flex items-center gap-2">
							<Mail class="size-4 text-muted-foreground" />
							<span class="font-medium">Email notifikasi bank (hanya baca)</span>
						</div>

						{#if data.connectors.length === 0}
							<div class="flex flex-col gap-2 rounded-lg border border-dashed p-3">
								<p class="text-xs text-muted-foreground">
									Belum ada aturan pengirim resmi email bank. Atur pengirim resmi untuk rekening
									kas/bankmu.
								</p>
								<div>{@render configureButton()}</div>
							</div>
						{:else}
							<ul class="flex flex-col gap-2">
								{#each data.connectors as connector (connector.id)}
									<li class="flex flex-col gap-2 rounded-lg border p-3">
										<div class="flex flex-wrap items-start justify-between gap-2">
											<div class="flex flex-col gap-0.5">
												<span class="font-medium">
													{connector.accountName}{connector.accountNumberLast4
														? ` · ${connector.accountNumberLast4}`
														: ''}
												</span>
												<span class="text-xs text-muted-foreground">
													Pengirim: {connector.senderFilter}
													{connector.mailboxHint ? ` · ${connector.mailboxHint}` : ''}
												</span>
												<span class="text-xs text-muted-foreground">
													Mulai {dateLabel(connector.effectiveFrom)}
												</span>
												{#if connector.imapEmail}
													<span class="text-xs text-muted-foreground">
														Mailbox: {connector.imapEmail} ·
														{connector.hasMailboxPassword
															? 'App password tersimpan di brankas'
															: 'App password belum disimpan'}
													</span>
												{/if}
												{#if connector.lastSyncedAt}
													<span class="text-xs text-muted-foreground">
														Sinkron {formatDateTime(connector.lastSyncedAt)} ·
														{connector.lastImportedCount} cocok, {connector.lastSkippedCount} dilewati
													</span>
												{/if}
											</div>
											<span
												class="rounded-full px-2.5 py-1 text-xs font-medium {connectorStatusClasses[
													connector.status
												]}"
											>
												{connectorStatusLabels[connector.status]}
											</span>
										</div>
										{#if connector.lastErrorReason}
											<p
												class="rounded-md border border-destructive/40 px-3 py-2 text-xs text-destructive"
												role="alert"
											>
												{connector.lastErrorReason}
											</p>
										{/if}
										<div class="flex flex-wrap gap-2">
											<ActionSheet
												label={connector.imapEmail ? 'Ubah mailbox' : 'Hubungkan mailbox'}
												variant="outline"
												title="Hubungkan mailbox"
												description="Sambungkan kotak masuk IMAP baca-saja (INBOX). App password disimpan terenkripsi di brankas."
												action="?/connectMailbox"
												submitLabel="Simpan mailbox"
											>
												{#snippet fields()}
													<input
														type="hidden"
														name="cashAccountId"
														value={connector.cashAccountId}
													/>
													<Field label="Host IMAP" id={`imap-host-${connector.id}`}>
														<Input
															id={`imap-host-${connector.id}`}
															name="host"
															value={connector.imapHost ?? ''}
															placeholder="imap.gmail.com"
															class="h-11 text-base md:text-sm"
															required
														/>
													</Field>
													<Field label="Port IMAP" id={`imap-port-${connector.id}`}>
														<Input
															id={`imap-port-${connector.id}`}
															name="port"
															type="number"
															min="1"
															max="65535"
															value={String(connector.imapPort ?? 993)}
															class="h-11 text-base md:text-sm"
															required
														/>
													</Field>
													<Field label="Email mailbox" id={`imap-email-${connector.id}`}>
														<Input
															id={`imap-email-${connector.id}`}
															name="email"
															type="email"
															value={connector.imapEmail ?? ''}
															placeholder="mutasi@toko.id"
															class="h-11 text-base md:text-sm"
															required
														/>
													</Field>
													<Field
														label="App password"
														id={`imap-pass-${connector.id}`}
														hint={connector.hasMailboxPassword
															? 'Kosongkan jika tidak ingin mengganti app password yang tersimpan.'
															: 'Disimpan terenkripsi di brankas dan tidak pernah dikirim balik.'}
													>
														<Input
															id={`imap-pass-${connector.id}`}
															name="password"
															type="password"
															autocomplete="new-password"
															placeholder={connector.hasMailboxPassword
																? 'Kosongkan jika tetap'
																: 'App password mailbox'}
															class="h-11 text-base md:text-sm"
															required={!connector.hasMailboxPassword}
														/>
													</Field>
													<Field label="Keamanan sambungan" id={`imap-secure-${connector.id}`}>
														<Select
															id={`imap-secure-${connector.id}`}
															name="secure"
															value={connector.imapSecure ? 'true' : 'false'}
														>
															<option value="true">SSL/TLS langsung (port 993)</option>
															<option value="false">STARTTLS (port 143)</option>
														</Select>
													</Field>
												{/snippet}
											</ActionSheet>
											<ActionSheet
												label="Ubah"
												variant="outline"
												title="Ubah aturan email mutasi"
												description="Perbarui pengirim resmi atau tanggal mulai untuk rekening ini."
												action="?/configureBankEmail"
												submitLabel="Simpan perubahan"
											>
												{#snippet fields()}
													{@render emailRuleFields(
														connector.cashAccountId,
														connector.senderFilter,
														connector.mailboxHint ?? '',
														connector.effectiveFrom,
														true
													)}
												{/snippet}
											</ActionSheet>
											<form method="POST" action="?/setStatus" use:enhance={withKey()}>
												<input type="hidden" name="connectorId" value={connector.id} />
												<input
													type="hidden"
													name="status"
													value={connector.status === 'nonaktif' ? 'menunggu_server' : 'nonaktif'}
												/>
												<Button type="submit" variant="outline" class="h-11">
													{connector.status === 'nonaktif' ? 'Aktifkan' : 'Nonaktifkan'}
												</Button>
											</form>
										</div>
									</li>
								{/each}
							</ul>
						{/if}
					</div>

					<Separator />

					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex flex-col gap-0.5">
							<span class="font-medium">API resmi bank / payment gateway</span>
							<span class="text-xs text-muted-foreground">
								Belum tersedia di v1. Pengiriman atau mutasi keluar lewat agen dilarang (R3).
							</span>
						</div>
						<span
							class="rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground"
						>
							Belum tersedia
						</span>
					</div>
				</div>
			</section>

			<section class="flex flex-col gap-3 rounded-xl border bg-card p-5">
				<div class="flex items-center gap-2">
					<Store class="size-5 text-muted-foreground" />
					<h2 class="text-base font-semibold">Marketplace</h2>
				</div>
				<Separator />
				<div class="flex flex-col gap-3 text-sm">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex flex-col gap-0.5">
							<div class="flex items-center gap-2">
								<span class="font-medium">Impor Seller Center (CSV/TSV)</span>
								<span
									class="rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800 dark:bg-green-950 dark:text-green-200"
								>
									Jalur utama v1
								</span>
							</div>
							<span class="text-xs text-muted-foreground">
								{#if data.latestSalesImport}
									Terakhir: {data.latestSalesImport.fileName} ({data.latestSalesImport
										.importedOrders} pesanan)
								{:else}
									Unggah laporan pesanan Shopee, Tokopedia, atau TikTok Shop
								{/if}
							</span>
						</div>
						<Button variant="outline" href={resolve('/(app)/penjualan/impor')} class="h-11">
							Buka Impor Penjualan
							<ArrowRight class="size-4" />
						</Button>
					</div>

					<Separator />

					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex flex-col gap-0.5">
							<span class="font-medium">API resmi Shopee · Tokopedia · TikTok Shop</span>
							<span class="text-xs text-muted-foreground">
								Memerlukan pendaftaran partner ISV resmi. Tidak ada formulir token palsu.
							</span>
						</div>
						<span
							class="rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground"
						>
							Belum tersedia
						</span>
					</div>
				</div>
			</section>

			<section class="flex flex-col gap-3 rounded-xl border bg-card p-5">
				<div class="flex items-center gap-2">
					<Megaphone class="size-5 text-muted-foreground" />
					<h2 class="text-base font-semibold">Media sosial</h2>
				</div>
				<Separator />
				<div class="flex flex-col gap-3 text-sm">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex flex-col gap-0.5">
							<span class="font-medium">API resmi lewat Postiz</span>
							<span class="text-xs text-muted-foreground">
								Siapkan daftar kanal, draf posting, dan persetujuan jadwal di modul Medsos.
							</span>
						</div>
						<Button variant="outline" href={resolve('/(app)/medsos')} class="h-11">
							Siapkan di Medsos
							<ArrowRight class="size-4" />
						</Button>
					</div>

					<Separator />

					<div class="flex flex-col gap-1.5">
						<div class="flex flex-wrap items-center justify-between gap-2">
							<span class="font-medium">Otomasi browser</span>
							<span
								class="rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground"
							>
								Nonaktif · Setelah MVP
							</span>
						</div>
						<p class="text-xs text-destructive">
							Peringatan: Otomasi browser melanggar ketentuan layanan Meta/TikTok dan berisiko akun
							dibatasi atau diblokir permanen.
						</p>
					</div>
				</div>
			</section>
		</div>
	</div>
</ModulePage>
