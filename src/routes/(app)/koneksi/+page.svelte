<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import ImagePlus from '@lucide/svelte/icons/image-plus';
	import Landmark from '@lucide/svelte/icons/landmark';
	import Mail from '@lucide/svelte/icons/mail';
	import Megaphone from '@lucide/svelte/icons/megaphone';
	import MessageCircle from '@lucide/svelte/icons/message-circle';
	import Plug from '@lucide/svelte/icons/plug';
	import Plus from '@lucide/svelte/icons/plus';
	import RefreshCw from '@lucide/svelte/icons/refresh-cw';
	import Server from '@lucide/svelte/icons/server';
	import ShieldAlert from '@lucide/svelte/icons/shield-alert';
	import Store from '@lucide/svelte/icons/store';
	import { cashAccountTypeLabels, cashAccountTypes } from '#lib/cash/ledger.js';
	import ActionSheet from '#lib/components/forms/ActionSheet.svelte';
	import Field from '#lib/components/forms/Field.svelte';
	import SavedNotice from '#lib/components/forms/SavedNotice.svelte';
	import Select from '#lib/components/forms/Select.svelte';
	import SocialConnectDialog from '#lib/components/koneksi/SocialConnectDialog.svelte';
	import SocialPlatformIcon from '#lib/components/koneksi/SocialPlatformIcon.svelte';
	import DesignServiceIcon from '#lib/components/koneksi/DesignServiceIcon.svelte';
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
	import { dateLabel, formatDateTime, formatElapsed } from '#lib/format.js';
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

	const activeProviderOrder: SocialPlatform[] = ['instagram', 'threads', 'facebook', 'tiktok'];
	const oauthCards = $derived(
		activeProviderOrder
			.map((platform) => data.oauthProviders.find((p) => p.platform === platform))
			.filter((p): p is NonNullable<typeof p> => Boolean(p))
	);
	const visibleChannels = $derived(
		data.channels.filter((c) => c.connectionMode !== 'browser_eksperimen')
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

	const doneMessage = $derived(form && 'done' in form ? form.done : (data.oauthDone ?? undefined));
	const errorMessage = $derived(
		form && 'message' in form ? form.message : (data.oauthError ?? undefined)
	);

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
				Rahasia OAuth dan kredensial terhubung disimpan terenkripsi di brankas server. Isi email dan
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
					<h2 class="text-base font-semibold">Layanan agen</h2>
				</div>
				<Separator />
				<div class="flex flex-col gap-3 text-sm">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex flex-col gap-0.5">
							<span class="font-medium">Mesin agen</span>
							<span class="text-xs text-muted-foreground">
								{#if data.health.lastSeenAt}
									Terakhir terlihat {formatDateTime(data.health.lastSeenAt)}
									{data.health.ageSeconds !== null
										? ` (${formatElapsed(data.health.ageSeconds)} lalu)`
										: ''}
								{:else}
									Mesin agen belum pernah terhubung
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
							<span class="font-medium">Model AI agen</span>
							<span class="text-xs text-muted-foreground">
								{#if data.health.agentPaused}
									Agen sedang dijeda oleh operator
								{:else if data.health.circuitSeconds > 0}
									Penyedia model AI sedang penuh, agen aktif lagi dalam {formatElapsed(
										data.health.circuitSeconds
									)}
								{:else if data.health.hermesCheckedAt && data.health.hermesState !== 'belum_dicek'}
									Diperiksa {formatDateTime(data.health.hermesCheckedAt)}
								{:else if data.health.lastSeenAt}
									Belum ada eksekusi sejak mesin agen terakhir dinyalakan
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
							Stok, PO, Penjualan, Kas, Persetujuan, dan Audit tetap berfungsi normal walaupun mesin
							agen sedang tidak aktif.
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

					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex flex-col gap-0.5">
							<div class="flex items-center gap-2">
								<Mail class="size-4 text-muted-foreground" />
								<span class="font-medium">Email notifikasi mutasi bank (hanya baca)</span>
								{#if data.gmailConnected}
									<span
										class="rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-medium text-green-800 dark:bg-green-950 dark:text-green-200"
									>
										{data.gmailLabel ?? 'Gmail tersambung'}
									</span>
								{:else if data.composioGmailConfigured}
									<span
										class="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
									>
										Gmail siap disambungkan
									</span>
								{/if}
							</div>
							<span class="text-xs text-muted-foreground">
								{data.gmailConnected
									? 'Akun Gmail tersambung melalui Composio.'
									: 'Sambungkan akun Gmail untuk membaca notifikasi mutasi bank.'}
							</span>
						</div>
						<div class="flex flex-wrap items-center gap-2">
							{#if data.composioGmailConfigured && !data.gmailConnected}
								<form
									method="POST"
									action="?/startGmailOAuth"
									use:enhance={() => {
										return async ({ result, update }) => {
											if (result.type === 'success' && typeof result.data?.authUrl === 'string') {
												window.location.assign(result.data.authUrl);
												return;
											}
											await update();
										};
									}}
								>
									<Button type="submit" size="sm" variant="outline" class="h-11">
										Sambungkan Gmail
									</Button>
								</form>
							{:else if data.gmailConnected}
								<form method="POST" action="?/disconnectGmail" use:enhance>
									<Button type="submit" size="sm" variant="ghost" class="h-11">
										Putuskan Gmail
									</Button>
								</form>
							{/if}
						</div>
					</div>

					<Separator />

					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex flex-col gap-0.5">
							<span class="font-medium">API resmi bank / payment gateway</span>
							<span class="text-xs text-muted-foreground">
								Belum tersedia di v1. Pengiriman atau mutasi keluar tidak bisa dilakukan otomatis
								oleh agen.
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

			<section id="whatsapp-crm" class="flex flex-col gap-3 rounded-xl border bg-card p-5">
				<div class="flex items-center gap-2">
					<MessageCircle class="size-5 text-muted-foreground" />
					<h2 class="text-base font-semibold">WhatsApp Bisnis (CRM &amp; Lead)</h2>
				</div>
				<div class="flex flex-wrap items-center justify-between gap-2 text-sm">
					<div class="flex flex-col gap-0.5">
						<div class="flex flex-wrap items-center gap-2">
							<span class="font-medium">WhatsApp Business</span>
							{#if data.whatsappConnected}
								<span
									class="rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-medium text-green-800 dark:bg-green-950 dark:text-green-200"
								>
									{data.whatsappLabel ?? 'Terhubung'}
								</span>
							{:else if data.composioWhatsAppConfigured}
								<span
									class="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
								>
									Siap disambungkan
								</span>
							{:else}
								<span
									class="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
								>
									Belum dikonfigurasi
								</span>
							{/if}
						</div>
						<span class="text-xs text-muted-foreground">
							{data.whatsappConnected
								? 'Akun WhatsApp Business tersambung melalui Composio untuk CRM & Lead.'
								: 'Sambungkan akun WhatsApp Business lewat Composio untuk tindak lanjut lead dan kontak.'}
						</span>
					</div>
					<div class="flex flex-wrap items-center gap-2">
						{#if data.composioWhatsAppConfigured && !data.whatsappConnected}
							<form
								method="POST"
								action="?/startWhatsAppOAuth"
								use:enhance={() => {
									return async ({ result, update }) => {
										if (result.type === 'success' && typeof result.data?.authUrl === 'string') {
											window.location.assign(result.data.authUrl);
											return;
										}
										await update();
									};
								}}
							>
								<Button type="submit" size="sm" variant="outline" class="h-11">
									Sambungkan WhatsApp
								</Button>
							</form>
						{:else if data.whatsappConnected}
							<form method="POST" action="?/disconnectWhatsApp" use:enhance>
								<Button type="submit" size="sm" variant="ghost" class="h-11">
									Putuskan WhatsApp
								</Button>
							</form>
						{/if}
					</div>
				</div>
			</section>

			<section id="desain-studio" class="flex flex-col gap-3 rounded-xl border bg-card p-5">
				<div class="flex items-center gap-2">
					<ImagePlus class="size-5 text-muted-foreground" />
					<h2 class="text-base font-semibold">Desain Studio (Canva, Figma &amp; PhotoRoom)</h2>
				</div>
				<div class="flex flex-col gap-3 text-sm">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex flex-col gap-0.5">
							<div class="flex flex-wrap items-center gap-2">
								<DesignServiceIcon service="canva" class="size-5" />
								<span class="font-medium">Canva</span>
								{#if data.canvaConnected}
									<span
										class="rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-medium text-green-800 dark:bg-green-950 dark:text-green-200"
									>
										{data.canvaLabel ?? 'Terhubung'}
									</span>
								{:else if data.composioCanvaConfigured}
									<span
										class="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
									>
										Siap disambungkan
									</span>
								{:else}
									<span
										class="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
									>
										Belum dikonfigurasi
									</span>
								{/if}
							</div>
							<span class="text-xs text-muted-foreground">
								{data.canvaConnected
									? 'Akun Canva tersambung melalui Composio untuk membuat & ekspor poster di Studio.'
									: 'Sambungkan akun Canva agar agen bisa membuat desain poster dan mengekspor PNG ke Studio.'}
							</span>
						</div>
						<div class="flex flex-wrap items-center gap-2">
							{#if data.composioCanvaConfigured && !data.canvaConnected}
								<form
									method="POST"
									action="?/startCanvaOAuth"
									use:enhance={() => {
										return async ({ result, update }) => {
											if (result.type === 'success' && typeof result.data?.authUrl === 'string') {
												window.location.assign(result.data.authUrl);
												return;
											}
											await update();
										};
									}}
								>
									<Button type="submit" size="sm" variant="outline" class="h-11">
										Sambungkan Canva
									</Button>
								</form>
							{:else if data.canvaConnected}
								<form method="POST" action="?/disconnectCanva" use:enhance>
									<Button type="submit" size="sm" variant="ghost" class="h-11">
										Putuskan Canva
									</Button>
								</form>
							{/if}
						</div>
					</div>

					<Separator />

					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex flex-col gap-0.5">
							<div class="flex flex-wrap items-center gap-2">
								<DesignServiceIcon service="figma" class="h-5 w-4" />
								<span class="font-medium">Figma</span>
								{#if data.figmaConnected}
									<span
										class="rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-medium text-green-800 dark:bg-green-950 dark:text-green-200"
									>
										{data.figmaLabel ?? 'Terhubung'}
									</span>
								{:else if data.composioFigmaConfigured}
									<span
										class="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
									>
										Siap disambungkan
									</span>
								{:else}
									<span
										class="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground"
									>
										Belum dikonfigurasi
									</span>
								{/if}
							</div>
							<span class="text-xs text-muted-foreground">
								{data.figmaConnected
									? 'Akun Figma tersambung melalui Composio untuk impor frame PNG & token desain.'
									: 'Sambungkan akun Figma agar agen bisa mengimpor gambar frame dari file Figma.'}
							</span>
						</div>
						<div class="flex flex-wrap items-center gap-2">
							{#if data.composioFigmaConfigured && !data.figmaConnected}
								<form
									method="POST"
									action="?/startFigmaOAuth"
									use:enhance={() => {
										return async ({ result, update }) => {
											if (result.type === 'success' && typeof result.data?.authUrl === 'string') {
												window.location.assign(result.data.authUrl);
												return;
											}
											await update();
										};
									}}
								>
									<Button type="submit" size="sm" variant="outline" class="h-11">
										Sambungkan Figma
									</Button>
								</form>
							{:else if data.figmaConnected}
								<form method="POST" action="?/disconnectFigma" use:enhance>
									<Button type="submit" size="sm" variant="ghost" class="h-11">
										Putuskan Figma
									</Button>
								</form>
							{/if}
						</div>
					</div>

					<Separator />

					<div class="flex flex-wrap items-center justify-between gap-2">
						<div class="flex flex-col gap-0.5">
							<span class="font-medium">PhotoRoom (Hapus latar &amp; foto produk AI)</span>
							<span class="text-xs text-muted-foreground">
								Berjalan otomatis melalui Composio Instant tanpa perlu login akun PhotoRoom.
							</span>
						</div>
						<span
							class="rounded-full px-2.5 py-1 text-xs font-medium {data.composioApiConfigured
								? 'bg-green-100 text-green-800 dark:bg-green-950 dark:text-green-200'
								: 'bg-muted text-muted-foreground'}"
						>
							{data.composioApiConfigured ? 'Aktif (Composio)' : 'Belum aktif'}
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
				<div class="flex items-center gap-2">
					<Megaphone class="size-5 text-muted-foreground" />
					<h2 class="text-base font-semibold">Media sosial</h2>
				</div>
				<Separator />

				<div class="grid grid-cols-[repeat(auto-fit,minmax(10.5rem,1fr))] gap-2">
					{#each oauthCards as provider (provider.platform)}
						{@const counts = channelCountsByPlatform[provider.platform]}
						<div class="flex flex-col justify-between gap-3 rounded-xl border bg-muted/30 p-3">
							<div class="flex flex-wrap items-start justify-between gap-2">
								<div class="flex min-w-0 items-center gap-2">
									<span class="flex size-8 items-center justify-center rounded-lg border bg-card">
										<SocialPlatformIcon platform={provider.platform} class="size-5" />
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
									Belum disiapkan: kunci {provider.label} belum diatur di server.
								</p>
							{:else if provider.platform === 'instagram'}
								<p class="text-xs text-muted-foreground">
									Harus akun Instagram Kreator atau Bisnis.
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

				{#if visibleChannels.length > 0}
					<Separator />
					<ul class="flex flex-col gap-2">
						{#each visibleChannels as ch (ch.id)}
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
														'Selesaikan checkpoint di browser pendampingmu (--login) lalu coba lagi.'}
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
											Jadwal posting (perlu persetujuan): {ch.allowSchedulePosts
												? 'Diizinkan'
												: 'Nonaktif'}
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
										<ActionSheet
											label="Putuskan"
											size="sm"
											variant="ghost"
											title={`Putuskan ${ch.displayName}?`}
											description="Menghapus token OAuth tersimpan dan menonaktifkan kanal ini."
											action="?/disconnectSocialOAuth"
											submitLabel="Putuskan"
										>
											{#snippet fields()}
												<input type="hidden" name="channelId" value={ch.id} />
											{/snippet}
										</ActionSheet>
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
