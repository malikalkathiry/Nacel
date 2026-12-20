<script lang="ts">
	import Moon from '@lucide/svelte/icons/moon';
	import Sun from '@lucide/svelte/icons/sun';
	import { mode, toggleMode } from 'mode-watcher';
	import { Button } from '#lib/components/ui/button/index.js';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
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
		<p class="text-sm text-muted-foreground">Akun dan pengaturan pribadi.</p>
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

	<section class="flex flex-col gap-4 rounded-xl border bg-card p-5" aria-labelledby="tampilan">
		<h2 id="tampilan" class="text-base font-medium">Tampilan</h2>
		<div class="flex flex-wrap items-center justify-between gap-3">
			<p class="text-sm text-muted-foreground">
				Mode saat ini: {mode.current === 'dark' ? 'gelap' : 'terang'}
			</p>
			<Button variant="outline" class="h-11" onclick={toggleMode}>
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
