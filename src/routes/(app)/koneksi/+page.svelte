<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import AtSign from '@lucide/svelte/icons/at-sign';
	import Camera from '@lucide/svelte/icons/camera';
	import Landmark from '@lucide/svelte/icons/landmark';
	import Mail from '@lucide/svelte/icons/mail';
	import Megaphone from '@lucide/svelte/icons/megaphone';
	import Plug from '@lucide/svelte/icons/plug';
	import Plus from '@lucide/svelte/icons/plus';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import Server from '@lucide/svelte/icons/server';
	import Share2 from '@lucide/svelte/icons/share-2';
	import ShieldAlert from '@lucide/svelte/icons/shield-alert';
	import Store from '@lucide/svelte/icons/store';
	import Video from '@lucide/svelte/icons/video';
	import { cashAccountTypeLabels, cashAccountTypes } from '#lib/cash/ledger.js';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import SocialBrowserDialog from '#lib/components/koneksi/SocialBrowserDialog.svelte';
	import SocialConnectDialog from '#lib/components/koneksi/SocialConnectDialog.svelte';
	import ChannelMonitoringSheet from '#lib/components/medsos/ChannelMonitoringSheet.svelte';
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
	import { COMPANION_EXPERIMENT_WARNING } from '#lib/medsos/companion.js';
	import {
		socialChannelSettableStatuses,
		socialChannelStatusClasses,
		socialChannelStatusLabels,
		socialOAuthPlatforms,
		socialPlatformLabels,
		type SocialPlatform
	} from '#lib/medsos/posts.js';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let selectedAccountId = $derived(data.cashAccounts[0]?.id ?? '');
	let senderFilterInput = $state('');
	let mailboxHintInput = $state('');
	let effectiveFromInput = $derived(data.today);

	let connectOpen = $state(false);
	let connectPlatform = $state<SocialPlatform>('instagram');
	let browserOpen = $state(false);
	let browserPlatform = $state<SocialPlatform>('instagram');
	let browserChannelId = $state<string | null>(null);
	let browserHandle = $state('');
	let browserDisplayName = $state('');

	const activeProviderOrder: SocialPlatform[] = ['instagram', 'facebook', 'tiktok'];
	const oauthCards = $derived(
		activeProviderOrder
			.map((platform) => data.oauthProviders.find((p) => p.platform === platform))
			.filter((p): p is NonNullable<typeof p> => Boolean(p))
	);
	const channelCountsByPlatform = $derived(
		Object.fromEntries(
			activeProviderOrder.map((platform) => {
				const list = data.channels.filter(
					(c) => c.platform === platform && c.connectionMode !== 'browser_eksperimen'
				);
				return [
					platform,
					{
						active: list.filter((c) => c.status === 'aktif').length,
						reconnect: list.filter((c) => c.status === 'perlu_sambung_ulang').length
					}
				];
			})
		) as Record<SocialPlatform, { active: number; reconnect: number }>
	);

	const browserConnectInfo = $derived(
		form && 'browserConnect' in form ? form.browserConnect : null
	);

	const doneMessage = $derived(form && 'done' in form ? form.done : (data.oauthDone ?? undefined));
	const errorMessage = $derived(
		form && 'message' in form ? form.message : (data.oauthError ?? undefined)
	);

	const platformIcons: Record<SocialPlatform, typeof Camera> = {
		facebook: Share2,
		instagram: Camera,
		threads: AtSign,
		tiktok: Video
	};

	const withKey = () => {
		return ({ formData }: { formData: FormData }) => {
			formData.set('idempotencyKey', crypto.randomUUID());
			return async ({ update }: { update: () => Promise<void> }) => {
				await update();
			};
		};
	};

	function openConnectDialog(platform: SocialPlatform) {
		connectPlatform = platform;
		connectOpen = true;
	}

	function openBrowserDialog(
		platform: SocialPlatform,
		channel?: { id: string; handle: string; displayName: string }
	) {
		browserPlatform = platform;
		browserChannelId = channel?.id ?? null;
		browserHandle = channel?.handle ?? '';
		browserDisplayName = channel?.displayName ?? '';
		browserOpen = true;
	}

	function isOAuthChannel(platform: SocialPlatform) {
		return (socialOAuthPlatforms as readonly string[]).includes(platform);
	}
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
			Belum ada rekening aktif. Gunakan tombol <span class="font-medium">Tambah rekening</span> di bagian
			Bank &amp; mutasi terlebih dulu.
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

{#snippet addAccountButton(variant: 'default' | 'outline' = 'outline')}
	<ActionSheet
		label="Tambah rekening"
		icon={Plus}
		{variant}
		title="Tambah rekening"
		description="Buat rekening kas, bank, atau catatan saldo marketplace."
		action="?/createAccount"
		submitLabel="Simpan rekening"
	>
		{#snippet fields()}
			<Field label="Nama rekening" id="acc-name">
				<Input
					id="acc-name"
					name="name"
					maxlength={80}
					required
					class="text-base md:text-sm"
					placeholder="Mis. BCA Utama atau Kas toko"
				/>
			</Field>
			<Field label="Jenis rekening" id="acc-type">
				<Select id="acc-type" name="accountType" value="bank" class="text-base md:text-sm" required>
					{#each cashAccountTypes as kind (kind)}
						<option value={kind}>{cashAccountTypeLabels[kind]}</option>
					{/each}
				</Select>
			</Field>
			<Field label="4 digit terakhir rekening (opsional)" id="acc-last4">
				<Input
					id="acc-last4"
					name="accountNumberLast4"
					maxlength={8}
					class="text-base md:text-sm"
					placeholder="1234"
				/>
			</Field>
			<Field label="Saldo awal (Rp)" id="acc-open">
				<Input
					id="acc-open"
					name="openingBalanceIdr"
					inputmode="numeric"
					value="0"
					class="text-base md:text-sm"
				/>
			</Field>
		{/snippet}
	</ActionSheet>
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
	description="Satu pintu untuk rekening kas/bank, kanal media sosial OAuth, dan impor marketplace."
	emptyTitle="Belum ada koneksi"
	emptyDescription="Koneksi yang kamu aktifkan akan tampil di sini."
	icon={Plug}
	hasData={true}
>
	{#snippet actions()}
		<Button type="button" class="h-11" onclick={() => openConnectDialog('instagram')}>
			<Plus class="size-4" /> Sambungkan medsos
		</Button>
	{/snippet}

	<div class="flex flex-col gap-4">
		<div
			class="flex items-start gap-3 rounded-xl border bg-muted/40 p-4 text-sm text-muted-foreground"
			role="note"
		>
			<ShieldAlert class="mt-0.5 size-5 shrink-0 text-foreground" />
			<p>
				Rahasia OAuth dan kata sandi IMAP disimpan terenkripsi di brankas server. Isi email dan
				pesan luar tidak pernah diperlakukan sebagai perintah agen.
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

			<section id="bank-mutasi" class="flex flex-col gap-3 rounded-xl border bg-card p-5">
				<div class="flex flex-wrap items-center justify-between gap-2">
					<div class="flex items-center gap-2">
						<Landmark class="size-5 text-muted-foreground" />
						<h2 class="text-base font-semibold">Bank &amp; mutasi</h2>
					</div>
					{@render addAccountButton(data.cashAccounts.length === 0 ? 'default' : 'outline')}
				</div>
				<Separator />
				<div class="flex flex-col gap-3 text-sm">
					{#if data.cashAccounts.length === 0}
						<p class="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
							Belum ada rekening kas atau bank. Tambahkan rekening langsung di sini sebelum mengatur
							mutasi email atau mencatat transaksi Kas.
						</p>
					{:else}
						<div class="flex flex-wrap items-center justify-between gap-2">
							<span class="text-xs font-medium text-muted-foreground">
								{data.cashAccounts.length} rekening aktif
							</span>
							<a href={resolve('/(app)/kas')} class="text-xs underline underline-offset-4">
								Lihat saldo &amp; transaksi di Kas
							</a>
						</div>
						<ul class="flex flex-wrap gap-1.5">
							{#each data.cashAccounts as acc (acc.id)}
								<li class="rounded-lg border bg-muted/40 px-2.5 py-1 text-xs">
									{acc.name}{acc.accountNumberLast4 ? ` · ${acc.accountNumberLast4}` : ''}
								</li>
							{/each}
						</ul>
					{/if}

					<Separator />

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
						<div class="flex flex-wrap items-center justify-between gap-2">
							<div class="flex items-center gap-2">
								<Mail class="size-4 text-muted-foreground" />
								<span class="font-medium">Email notifikasi bank (hanya baca)</span>
							</div>
							{#if data.connectors.length > 0}
								{@render configureButton()}
							{/if}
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
													{connector.accountName}
													{connector.accountNumberLast4 ? ` · ${connector.accountNumberLast4}` : ''}
												</span>
												<span class="text-xs text-muted-foreground">
													Pengirim: {connector.senderFilter}
													{connector.mailboxHint ? ` · ${connector.mailboxHint}` : ''}
												</span>
												{#if connector.imapEmail}
													<span class="text-xs text-muted-foreground">
														Mailbox: {connector.imapEmail} ({connector.imapHost}:{connector.imapPort})
														· {connector.hasMailboxPassword
															? 'App password tersimpan'
															: 'Tanpa sandi'}
													</span>
												{:else}
													<span class="text-xs text-muted-foreground">
														Mailbox IMAP belum dihubungkan
													</span>
												{/if}
												<span class="text-xs text-muted-foreground">
													Mulai {dateLabel(connector.effectiveFrom)}
													{connector.lastSyncedAt
														? ` · Terakhir sinkron ${formatDateTime(connector.lastSyncedAt)}`
														: ''}
													{connector.lastImportedCount > 0 || connector.lastSkippedCount > 0
														? ` · ${connector.lastImportedCount} impor, ${connector.lastSkippedCount} dilewati`
														: ''}
												</span>
												{#if connector.lastErrorReason}
													<span class="text-xs text-destructive">{connector.lastErrorReason}</span>
												{/if}
											</div>
											<span
												class="rounded-full px-2.5 py-0.5 text-xs font-medium {connectorStatusClasses[
													connector.status
												]}"
											>
												{connectorStatusLabels[connector.status]}
											</span>
										</div>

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
								Belum tersedia · Butuh pendaftaran partner ISV resmi.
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

			<section id="media-sosial" class="flex flex-col gap-3 rounded-xl border bg-card p-5">
				<div class="flex flex-wrap items-center justify-between gap-2">
					<div class="flex items-center gap-2">
						<Megaphone class="size-5 text-muted-foreground" />
						<h2 class="text-base font-semibold">Media sosial</h2>
					</div>
					<Button
						type="button"
						variant="outline"
						class="h-11"
						onclick={() => openConnectDialog('instagram')}
					>
						<Plus class="size-4" /> Sambungkan
					</Button>
				</div>
				<Separator />

				<div class="grid grid-cols-[repeat(auto-fit,minmax(10.5rem,1fr))] gap-2">
					{#each oauthCards as provider (provider.platform)}
						{@const Icon = platformIcons[provider.platform]}
						{@const counts = channelCountsByPlatform[provider.platform]}
						<div class="flex flex-col justify-between gap-3 rounded-xl border bg-muted/30 p-3">
							<div class="flex flex-wrap items-start justify-between gap-2">
								<div class="flex min-w-0 items-center gap-2">
									<span class="flex size-8 items-center justify-center rounded-lg border bg-card">
										<Icon class="size-4" />
									</span>
									<span class="text-sm font-medium">{provider.label}</span>
								</div>
								{#if counts.active > 0}
									<span
										class="rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-medium text-green-800 dark:bg-green-950 dark:text-green-200"
									>
										Aktif ({counts.active})
									</span>
								{:else if counts.reconnect > 0}
									<span
										class="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200"
									>
										Perlu sambung ulang
									</span>
								{:else if !provider.configured}
									<span
										class="rounded-full bg-muted px-2 py-0.5 text-[11px] whitespace-nowrap text-muted-foreground"
									>
										Nonaktif
									</span>
								{:else}
									<span
										class="rounded-full bg-muted px-2 py-0.5 text-[11px] whitespace-nowrap text-muted-foreground"
									>
										Belum tersambung
									</span>
								{/if}
							</div>
							{#if !provider.configured}
								<p class="text-xs text-muted-foreground">
									Aplikasi OAuth {provider.label} belum disiapkan di server.
								</p>
							{/if}
							<Button
								type="button"
								variant="outline"
								size="sm"
								class="h-11 w-full"
								disabled={!provider.configured}
								onclick={() => openConnectDialog(provider.platform)}
							>
								{!provider.configured
									? 'Belum disiapkan'
									: counts.reconnect > 0 && counts.active === 0
										? 'Sambung ulang'
										: 'Sambungkan'}
							</Button>
						</div>
					{/each}
				</div>

				<div
					id="medsos-eksperimen"
					class="flex flex-col gap-3 rounded-xl border border-amber-300 bg-amber-50/60 p-4 dark:border-amber-800 dark:bg-amber-950/20"
				>
					<div class="flex flex-wrap items-start justify-between gap-2">
						<div class="flex flex-col gap-1">
							<div class="flex flex-wrap items-center gap-2">
								<h3 class="text-sm font-semibold">Eksperimen pendamping lokal (tanpa API resmi)</h3>
								<span
									class="rounded-full bg-amber-200 px-2 py-0.5 text-[11px] font-medium text-amber-950 dark:bg-amber-900 dark:text-amber-100"
								>
									Eksperimen
								</span>
								{#if !data.medsosBrowserEnabled}
									<span
										class="rounded-full bg-destructive/15 px-2 py-0.5 text-[11px] font-medium text-destructive"
									>
										Dimatikan oleh pengelola server
									</span>
								{/if}
							</div>
							<p class="text-xs leading-relaxed text-amber-950/90 dark:text-amber-100/90">
								{COMPANION_EXPERIMENT_WARNING}
							</p>
							<p class="text-[11px] text-muted-foreground">
								Langkah singkat: 1) Buat kode pairing → 2) Jalankan pendamping &amp; login di profil
								khusus Nacel → 3) Jalankan <span class="font-mono">--watch</span> di komputer Anda.
							</p>
						</div>
						<Button
							type="button"
							variant="outline"
							size="sm"
							class="h-11"
							disabled={!data.medsosBrowserEnabled}
							onclick={() => openBrowserDialog('instagram')}
						>
							Sambungkan pendamping lokal
						</Button>
					</div>

					{#if browserConnectInfo}
						<div
							class="flex flex-col gap-2 rounded-lg border border-amber-400 bg-background p-3 text-xs"
							role="status"
						>
							<p class="font-medium text-foreground">
								Kode pairing sekali pakai untuk {socialPlatformLabels[browserConnectInfo.platform]}
								({browserConnectInfo.handle}) · tampil sekali:
							</p>
							{#if browserConnectInfo.connectMode === 'upload'}
								<p class="text-muted-foreground">
									Mode lanjutan F dipilih: jalankan skrip unggah cookie sesi terenkripsi ke server:
								</p>
								<pre
									class="overflow-x-auto rounded bg-muted p-2 font-mono text-[11px]">node scripts/connect-social.ts --url {data.appOrigin} --platform {browserConnectInfo.platform} --code {browserConnectInfo.code}</pre>
							{:else}
								<p class="text-muted-foreground">
									Jalankan di komputer Anda (Chromium profil khusus Nacel akan terbuka untuk login
									termasuk 2FA; cookie tetap di komputer Anda):
								</p>
								<pre
									class="overflow-x-auto rounded bg-muted p-2 font-mono text-[11px]">node scripts/nacel-companion.ts --url {data.appOrigin} --code {browserConnectInfo.code}</pre>
								<p class="text-muted-foreground">
									Setelah login selesai, jalankan bacaan berkala (komputer harus menyala):
									<span class="font-mono">node scripts/nacel-companion.ts --watch</span>
								</p>
							{/if}
							<p class="text-[11px] text-muted-foreground">
								Berlaku sampai {formatDateTime(browserConnectInfo.expiresAt)} dan otomatis hangus setelah
								dipakai.
							</p>
						</div>
					{/if}
				</div>

				{#if data.channels.length > 0}
					<Separator />
					<ul class="flex flex-col gap-2">
						{#each data.channels as ch (ch.id)}
							<li class="flex flex-col gap-2 rounded-lg border p-3 text-sm">
								<div class="flex flex-wrap items-start justify-between gap-2">
									<div class="min-w-0">
										<div class="flex flex-wrap items-center gap-2">
											<p class="truncate font-medium">{ch.displayName}</p>
											{#if ch.connectionMode === 'browser_eksperimen'}
												<span
													class="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900 dark:bg-amber-950 dark:text-amber-200"
												>
													Eksperimen
												</span>
											{/if}
										</div>
										<p class="truncate text-xs text-muted-foreground">
											{socialPlatformLabels[ch.platform]} · {ch.handle}
											{ch.pageName ? ` · Page: ${ch.pageName}` : ''}
										</p>
										{#if ch.connectionMode === 'browser_eksperimen'}
											<p class="text-xs text-muted-foreground">
												{#if ch.hasCompanionToken}
													Pendamping terhubung · terakhir aktif
													{ch.companionLastSeenAt
														? formatDateTime(ch.companionLastSeenAt)
														: 'baru saja'} · sesi tetap lokal (belum terbukti terhadap Instagram sungguhan)
												{:else if ch.hasBrowserSession}
													Sesi cookie terenkripsi tersimpan di brankas (mode F) · belum terbukti
													terhadap Instagram sungguhan
												{:else}
													Belum ada pendamping lokal atau sesi browser tersimpan
												{/if}
											</p>
											{#if ch.status === 'perlu_verifikasi'}
												<p class="text-xs text-orange-700 dark:text-orange-300">
													Verifikasi dibutuhkan: {ch.browserCheckpointReason ??
														'Selesaikan checkpoint di browser pendamping Anda (--login) lalu coba lagi.'}
												</p>
											{:else if ch.companionStatusReason}
												<p class="text-xs text-muted-foreground">
													Keadaan pendamping: {ch.companionStatusReason}
												</p>
											{:else if ch.browserCheckpointReason}
												<p class="text-xs text-muted-foreground">
													Keadaan pembaca: {ch.browserCheckpointReason}
												</p>
											{/if}
										{:else if ch.hasOAuthToken}
											<p class="text-xs text-muted-foreground">
												OAuth tersimpan terenkripsi
												{#if ch.tokenExpiresAt}
													· berlaku s.d. {formatDateTime(ch.tokenExpiresAt)} (tanpa refresh otomatis)
												{/if}
											</p>
										{/if}
										{#if ch.status === 'perlu_sambung_ulang' && ch.note}
											<p class="text-xs text-amber-700 dark:text-amber-300">{ch.note}</p>
										{/if}
										<p class="text-xs text-muted-foreground">
											Jadwal posting (R2): {ch.allowSchedulePosts ? 'Diizinkan' : 'Nonaktif'}
											{#if ch.monitorWeeklyInsights || ch.monitorComments || ch.monitorMentions}
												· Pantauan aktif
											{/if}
										</p>
									</div>
									<span
										class="rounded-full px-2.5 py-0.5 text-xs font-medium {socialChannelStatusClasses[
											ch.status
										]}"
									>
										{socialChannelStatusLabels[ch.status]}
									</span>
								</div>

								<div class="flex flex-wrap gap-2">
									{#if ch.connectionMode === 'browser_eksperimen'}
										<Button
											type="button"
											size="sm"
											variant={ch.status === 'perlu_verifikasi' ? 'default' : 'outline'}
											class="h-9"
											disabled={!data.medsosBrowserEnabled}
											onclick={() =>
												openBrowserDialog(ch.platform, {
													id: ch.id,
													handle: ch.handle,
													displayName: ch.displayName
												})}
										>
											<RefreshCw class="size-3.5" />
											{ch.status === 'perlu_verifikasi'
												? 'Verifikasi di komputer saya'
												: 'Sambung ulang komputer'}
										</Button>
										{#if ch.hasCompanionToken || ch.hasBrowserSession}
											<ActionSheet
												label={ch.hasCompanionToken ? 'Putuskan pendamping' : 'Putuskan sesi'}
												size="sm"
												variant="ghost"
												title={`Putuskan ${ch.displayName}?`}
												description="Mencabut token pendamping lokal serta menghapus sesi terenkripsi dan mematikan pantauan browser kanal ini."
												action="?/disconnectBrowser"
												submitLabel={ch.hasCompanionToken ? 'Putuskan pendamping' : 'Putuskan sesi'}
											>
												{#snippet fields()}
													<input type="hidden" name="channelId" value={ch.id} />
												{/snippet}
											</ActionSheet>
										{/if}
									{:else if ch.status === 'pilih_halaman'}
										<ActionSheet
											label="Pilih Page"
											size="sm"
											variant="outline"
											title={`Pilih Page untuk ${ch.displayName}`}
											description="Pilih Page atau akun bisnis yang akan dipakai untuk penjadwalan internal."
											action="?/selectPage"
											submitLabel="Simpan Page"
										>
											{#snippet fields()}
												<input type="hidden" name="channelId" value={ch.id} />
												{#if ch.availablePages.length > 0}
													<Field label="Daftar Page dari OAuth" id={`oauth-page-${ch.id}`}>
														<Select
															id={`oauth-page-${ch.id}`}
															name="pageName"
															value={ch.availablePages[0]?.name ?? ''}
															required
														>
															{#each ch.availablePages as page (page.id)}
																<option value={page.name}>
																	{page.name}{page.username ? ` (@${page.username})` : ''}
																</option>
															{/each}
														</Select>
													</Field>
												{:else}
													<Field label="Nama Page bisnis" id={`oauth-page-${ch.id}`}>
														<Input
															id={`oauth-page-${ch.id}`}
															name="pageName"
															required
															maxlength={120}
															placeholder="Nama Page"
														/>
													</Field>
												{/if}
											{/snippet}
										</ActionSheet>
									{:else if isOAuthChannel(ch.platform)}
										<form method="POST" action="?/startOAuth">
											<input type="hidden" name="platform" value={ch.platform} />
											<input type="hidden" name="channelId" value={ch.id} />
											<Button type="submit" size="sm" variant="outline" class="h-9">
												<RefreshCw class="size-3.5" /> Sambung ulang OAuth
											</Button>
										</form>
									{/if}
									<ChannelMonitoringSheet
										channel={ch}
										providers={data.oauthProviders}
										onReconnect={openConnectDialog}
									/>
									<ActionSheet
										label="Ubah status"
										size="sm"
										variant="ghost"
										title={`Status ${ch.displayName}`}
										description="Atur keaktifan kanal untuk penjadwalan internal di Medsos."
										action="?/setChannelStatus"
										submitLabel="Simpan status"
									>
										{#snippet fields()}
											<input type="hidden" name="channelId" value={ch.id} />
											<Field label="Status kanal" id={`ch-st-${ch.id}`}>
												<Select id={`ch-st-${ch.id}`} name="status" value={ch.status} required>
													{#each socialChannelSettableStatuses as st (st)}
														<option value={st}>{socialChannelStatusLabels[st]}</option>
													{/each}
												</Select>
											</Field>
											<Field label="Catatan (opsional)" id={`ch-note-${ch.id}`}>
												<Input
													id={`ch-note-${ch.id}`}
													name="note"
													value={ch.note ?? ''}
													maxlength={300}
												/>
											</Field>
										{/snippet}
									</ActionSheet>
								</div>
							</li>
						{/each}
					</ul>
				{/if}

				<div class="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
					<span class="text-xs text-muted-foreground">
						Setelah kanal tersambung, susun jadwal posting di modul Medsos.
					</span>
					<Button variant="outline" size="sm" href={resolve('/(app)/medsos')} class="h-9">
						Buka Medsos <ArrowRight class="size-3.5" />
					</Button>
				</div>
			</section>
		</div>
	</div>
</ModulePage>

<SocialConnectDialog
	bind:open={connectOpen}
	bind:selectedPlatform={connectPlatform}
	providers={data.oauthProviders}
	channels={data.channels}
	errorMessage={errorMessage ?? null}
/>

<SocialBrowserDialog
	bind:open={browserOpen}
	bind:selectedPlatform={browserPlatform}
	bind:channelId={browserChannelId}
	bind:handleValue={browserHandle}
	bind:displayNameValue={browserDisplayName}
	enabled={data.medsosBrowserEnabled}
/>
