<script lang="ts">
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { Button } from '#lib/components/ui/button/index.js';

	const notFound = $derived(page.status === 404);
	const message = $derived(
		page.status >= 500
			? 'Ada gangguan di server. Coba lagi sebentar lagi.'
			: page.error?.message === 'Not Found'
				? 'Alamat ini tidak ada di Nacel.'
				: (page.error?.message ?? 'Coba lagi sebentar lagi.')
	);
</script>

<svelte:head>
	<title>{notFound ? 'Tidak ditemukan' : 'Terjadi masalah'} · Nacel</title>
</svelte:head>

<div class="mx-auto flex w-full max-w-md flex-col items-center gap-4 p-8 text-center">
	<p class="text-4xl font-semibold tracking-tight text-muted-foreground">{page.status}</p>
	<h1 class="text-xl font-semibold">
		{notFound ? 'Halaman tidak ditemukan' : 'Terjadi masalah'}
	</h1>
	<p class="text-sm text-muted-foreground">
		{message}
	</p>
	<Button href={resolve('/(app)')} class="h-11">Kembali ke dashboard</Button>
</div>
