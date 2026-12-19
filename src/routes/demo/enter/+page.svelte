<script lang="ts">
	import { resolve } from '$app/paths';
	import { onMount } from 'svelte';
	import Logo from '#lib/components/brand/Logo.svelte';

	import { Button } from '#lib/components/ui/button/index.js';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
	let status = $state<'masuk' | 'konfirmasi' | 'gagal' | 'ditutup'>('masuk');
	let token = '';

	async function enter() {
		status = 'masuk';
		const response = await fetch('/api/demo/exchange', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			credentials: 'same-origin',
			body: JSON.stringify({ token })
		});
		if (response.ok) {
			window.location.replace('/');
			return;
		}
		status = response.status === 403 ? 'ditutup' : 'gagal';
	}

	onMount(() => {
		token = window.location.hash.slice(1);
		history.replaceState(null, '', '/demo/enter');
		if (data.hasSession) status = 'konfirmasi';
		else void enter();
	});
</script>

<svelte:head>
	<title>Masuk demo · Nacel</title>
	<meta name="robots" content="noindex" />
</svelte:head>

<main
	class="mx-auto flex min-h-dvh max-w-sm flex-col items-center justify-center gap-4 px-6 text-center"
>
	<Logo size={44} />
	{#if status === 'masuk'}
		<h1 class="text-xl font-semibold">Membuka workspace demo</h1>
		<p class="text-muted-foreground">Sebentar, sesi demo sedang disiapkan.</p>
	{:else if status === 'konfirmasi'}
		<h1 class="text-xl font-semibold">Ganti ke workspace demo?</h1>
		<p class="text-muted-foreground">
			Kamu sudah masuk. Melanjutkan akan keluar dari sesi sekarang dan membuka workspace demo.
		</p>
		<Button class="h-11" onclick={enter}>Lanjutkan ke workspace demo</Button>
	{:else if status === 'ditutup'}
		<h1 class="text-xl font-semibold">Masuk demo sedang ditutup</h1>
		<p class="text-muted-foreground">Coba lagi nanti atau hubungi pemilik demo.</p>
	{:else}
		<h1 class="text-xl font-semibold">Kode demo tidak berlaku</h1>
		<p class="text-muted-foreground">
			Kode ini salah, sudah dicabut, atau sudah kedaluwarsa. Minta kode baru ke pemilik demo.
		</p>
		<a class="text-sm underline" href={resolve('/masuk')}>Masuk dengan email dan kata sandi</a>
	{/if}
</main>
