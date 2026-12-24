<script lang="ts">
	import { enhance } from '$app/forms';
	import Moon from '@lucide/svelte/icons/moon';
	import Sun from '@lucide/svelte/icons/sun';
	import { mode } from 'mode-watcher';
	import { toggleThemeWithRipple } from '#lib/theme-transition.js';
	import { Button } from '#lib/components/ui/button/index.js';
	import { Input } from '#lib/components/ui/input/index.js';
	import { Label } from '#lib/components/ui/label/index.js';
	import Select from '#lib/components/forms/Select.svelte';
	import { timezoneZone, workspaceTimezones } from '#lib/format.js';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let savingName = $state(false);
	let savingWorkspaceName = $state(false);
	let savingPassword = $state(false);
	let savingTimezone = $state(false);
	let savingAutomation = $state(false);
	const zoneCities: Record<string, string> = {
		'Asia/Jakarta': 'Jawa, Sumatra, Kalimantan Barat dan Tengah',
		'Asia/Makassar': 'Bali, Nusa Tenggara, Sulawesi, Kalimantan Selatan, Timur, Utara',
		'Asia/Jayapura': 'Maluku dan Papua'
	};
	const triggers = [
		{ key: 'lowStock', label: 'Stok menipis', hint: 'Stok produk turun ke batas minimumnya.' },
		{ key: 'newOrder', label: 'Pesanan baru', hint: 'Pesanan baru tercatat di Penjualan.' },
		{ key: 'newLead', label: 'Lead baru', hint: 'Lead baru masuk ke CRM.' },
		{
			key: 'postFailed',
			label: 'Posting medsos gagal',
			hint: 'Posting gagal terbit di salah satu kanal.'
		},
		{
			key: 'dailyDigest',
			label: 'Ringkasan harian',
			hint: 'Penjualan, kas, stok, dan posting kemarin dan hari ini.'
		},
		{
			key: 'weeklyDigest',
			label: 'Ringkasan mingguan',
			hint: 'Disiapkan tiap Senin untuk 7 hari terakhir.'
		}
	] as const;
	const zoneLabel = $derived(timezoneZone(data.timezone).label);
	const account = $derived(data.account);

	const details = $derived([
		{ label: 'Nama', value: account.name ?? 'Belum diisi' },
		{ label: 'Email', value: account.email },
		{ label: 'Usaha', value: account.workspaceName },
		{ label: 'Jenis akun', value: account.isDemo ? 'Demo' : 'Terdaftar' }
	]);
</script>

<svelte:head>
	<title>Profil · Nacel</title>
</svelte:head>

<div class="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 md:p-8">
	<header class="flex flex-col gap-1">
		<h1 class="text-2xl font-semibold tracking-tight">Profil</h1>
		<p class="text-sm text-muted-foreground">Akun, pengaturan usaha, dan otomasi agen.</p>
	</header>

	<section class="rounded-xl border bg-card p-5" aria-labelledby="akun">
		<h2 id="akun" class="mb-4 text-base font-medium">Akun</h2>
		<dl class="grid gap-4 sm:grid-cols-2">
			{#each details as item (item.label)}
				<div class="flex min-w-0 flex-col gap-1">
					<dt class="text-sm text-muted-foreground">{item.label}</dt>
					<dd class="text-sm font-medium break-words">{item.value}</dd>
				</div>
			{/each}
		</dl>
	</section>

	<section class="flex flex-col gap-4 rounded-xl border bg-card p-5" aria-labelledby="ubah-usaha">
		<h2 id="ubah-usaha" class="text-base font-medium">Ubah nama usaha / toko</h2>
		<form
			method="POST"
			action="?/renameWorkspace"
			class="flex flex-col gap-3"
			use:enhance={() => {
				savingWorkspaceName = true;
				return async ({ update }) => {
					await update({ reset: false });
					savingWorkspaceName = false;
				};
			}}
		>
			<div class="flex flex-col gap-2">
				<Label for="nama-usaha">Nama usaha / toko</Label>
				<Input
					id="nama-usaha"
					name="workspaceName"
					required
					maxlength={120}
					value={account.workspaceName}
					class="h-11"
				/>
			</div>
			{#if form?.workspaceRename}
				<p class="text-sm text-destructive" role="alert">{form.workspaceRename}</p>
			{:else if form?.workspaceRenamed}
				<p class="text-sm text-muted-foreground" role="status">Nama usaha tersimpan.</p>
			{/if}
			<Button type="submit" class="h-11 w-fit" disabled={savingWorkspaceName}>
				Simpan nama usaha
			</Button>
		</form>
	</section>

	<section class="flex flex-col gap-4 rounded-xl border bg-card p-5" aria-labelledby="zona-waktu">
		<h2 id="zona-waktu" class="text-base font-medium">Zona waktu usaha</h2>
		<form
			method="POST"
			action="?/timezone"
			class="flex flex-col gap-3"
			use:enhance={() => {
				savingTimezone = true;
				return async ({ update }) => {
					await update({ reset: false });
					savingTimezone = false;
				};
			}}
		>
			<div class="flex flex-col gap-2">
				<Label for="zona">Zona waktu</Label>
				<Select id="zona" name="timezone" value={data.timezone} class="h-11">
					{#each Object.entries(workspaceTimezones) as [zone, { label }] (zone)}
						<option value={zone}>{label} · {zoneCities[zone]}</option>
					{/each}
				</Select>
				<p class="text-xs text-muted-foreground">
					Dipakai untuk tanggal, periode dashboard, jadwal posting, dan jam ringkasan otomasi.
				</p>
			</div>
			{#if form?.timezoneError}
				<p class="text-sm text-destructive" role="alert">{form.timezoneError}</p>
			{:else if form?.timezoneSaved}
				<p class="text-sm text-muted-foreground" role="status">Zona waktu tersimpan.</p>
			{/if}
			<Button type="submit" class="h-11 w-fit" disabled={savingTimezone}>Simpan zona waktu</Button>
		</form>
	</section>

	<section class="flex flex-col gap-4 rounded-xl border bg-card p-5" aria-labelledby="otomasi">
		<div class="flex flex-col gap-1">
			<h2 id="otomasi" class="text-base font-medium">Otomasi agen</h2>
			<p class="text-sm text-muted-foreground">
				Saat kejadian yang kamu pilih terjadi, agen menyiapkan ringkasan dan usulan di percakapan
				Otomasi di halaman Agen. Agen tidak menjalankan perubahan sendiri dan tidak mengirim pesan
				ke luar; semua usulannya menunggu persetujuanmu di Persetujuan.
			</p>
		</div>
		<form
			method="POST"
			action="?/automation"
			class="flex flex-col gap-3"
			use:enhance={() => {
				savingAutomation = true;
				return async ({ update }) => {
					await update({ reset: false });
					savingAutomation = false;
				};
			}}
		>
			<fieldset class="flex flex-col gap-2">
				<legend class="sr-only">Pemicu otomasi</legend>
				{#each triggers as item (item.key)}
					<label
						class="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-lg border p-3 text-sm"
					>
						<span class="flex flex-col gap-0.5">
							<span class="font-medium">{item.label}</span>
							<span class="text-xs text-muted-foreground">{item.hint}</span>
						</span>
						<input
							type="checkbox"
							name={item.key}
							value="true"
							checked={data.automation[item.key]}
							class="size-4 shrink-0"
						/>
					</label>
				{/each}
			</fieldset>
			<div class="flex flex-col gap-2">
				<Label for="jam-ringkasan">Jam ringkasan ({zoneLabel})</Label>
				<Select
					id="jam-ringkasan"
					name="digestHour"
					value={String(data.automation.digestHour)}
					class="h-11 sm:w-48"
				>
					{#each Array.from({ length: 24 }, (_, hour) => hour) as hour (hour)}
						<option value={String(hour)}>{String(hour).padStart(2, '0')}.00</option>
					{/each}
				</Select>
				<p class="text-xs text-muted-foreground">
					Ringkasan dan kejadian butuh mesin agen menyala. Kejadian yang menunggu lebih dari sehari
					dilewati, dan otomasi memakai jatah pesan agen harian usahamu.
				</p>
			</div>
			{#if form?.automationError}
				<p class="text-sm text-destructive" role="alert">{form.automationError}</p>
			{:else if form?.automationSaved}
				<p class="text-sm text-muted-foreground" role="status">Pengaturan otomasi tersimpan.</p>
			{/if}
			<Button type="submit" class="h-11 w-fit" disabled={savingAutomation}>Simpan otomasi</Button>
		</form>
	</section>

	{#if !account.isDemo}
		<section class="flex flex-col gap-4 rounded-xl border bg-card p-5" aria-labelledby="ubah-nama">
			<h2 id="ubah-nama" class="text-base font-medium">Ubah nama</h2>
			<form
				method="POST"
				action="?/rename"
				class="flex flex-col gap-3"
				use:enhance={() => {
					savingName = true;
					return async ({ update }) => {
						await update({ reset: false });
						savingName = false;
					};
				}}
			>
				<div class="flex flex-col gap-2">
					<Label for="nama">Nama</Label>
					<Input
						id="nama"
						name="name"
						required
						maxlength={120}
						value={account.name ?? ''}
						class="h-11"
					/>
				</div>
				{#if form?.rename}
					<p class="text-sm text-destructive" role="alert">{form.rename}</p>
				{:else if form?.renamed}
					<p class="text-sm text-muted-foreground" role="status">Nama tersimpan.</p>
				{/if}
				<Button type="submit" class="h-11 w-fit" disabled={savingName}>Simpan nama</Button>
			</form>
		</section>

		<section
			class="flex flex-col gap-4 rounded-xl border bg-card p-5"
			aria-labelledby="ganti-sandi"
		>
			<h2 id="ganti-sandi" class="text-base font-medium">Ganti kata sandi</h2>
			{#if account.mustChangePassword}
				<p class="text-sm text-destructive" role="alert">
					Kamu masih memakai kata sandi bawaan. Ganti dulu sebelum memakai Nacel.
				</p>
			{/if}
			<form
				method="POST"
				action="?/password"
				class="flex flex-col gap-3"
				use:enhance={() => {
					savingPassword = true;
					return async ({ update }) => {
						await update();
						savingPassword = false;
					};
				}}
			>
				<div class="flex flex-col gap-2">
					<Label for="sandi-lama">Kata sandi saat ini</Label>
					<Input
						id="sandi-lama"
						name="currentPassword"
						type="password"
						required
						autocomplete="current-password"
						class="h-11"
					/>
				</div>
				<div class="flex flex-col gap-2">
					<Label for="sandi-baru">Kata sandi baru</Label>
					<Input
						id="sandi-baru"
						name="newPassword"
						type="password"
						required
						minlength={10}
						autocomplete="new-password"
						class="h-11"
					/>
					<p class="text-xs text-muted-foreground">
						Minimal 10 karakter. Perangkat lain akan keluar otomatis.
					</p>
				</div>
				{#if form?.password}
					<p class="text-sm text-destructive" role="alert">{form.password}</p>
				{:else if form?.passwordChanged}
					<p class="text-sm text-muted-foreground" role="status">Kata sandi diganti.</p>
				{/if}
				<Button type="submit" class="h-11 w-fit" disabled={savingPassword}>Ganti kata sandi</Button>
			</form>
		</section>
	{/if}

	<section class="flex flex-col gap-4 rounded-xl border bg-card p-5" aria-labelledby="tampilan">
		<h2 id="tampilan" class="text-base font-medium">Tampilan</h2>
		<div class="flex flex-wrap items-center justify-between gap-3">
			<p class="text-sm text-muted-foreground">
				Mode saat ini: {mode.current === 'dark' ? 'gelap' : 'terang'}
			</p>
			<Button variant="outline" class="h-11" onclick={toggleThemeWithRipple}>
				<Sun class="size-4 dark:hidden" />
				<Moon class="hidden size-4 dark:block" />
				Ganti mode terang atau gelap
			</Button>
		</div>
	</section>

	<section class="flex flex-col gap-4 rounded-xl border bg-card p-5" aria-labelledby="sesi">
		<h2 id="sesi" class="text-base font-medium">Sesi</h2>
		<form method="POST" action="/logout">
			<Button type="submit" variant="outline" class="h-11">Keluar</Button>
		</form>
	</section>
</div>
