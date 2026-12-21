<script lang="ts">
	import Logo from '#lib/components/brand/Logo.svelte';
</script>

<svelte:head>
	<title>Penghapusan Data · Nacel</title>
</svelte:head>

<main class="mx-auto flex min-h-dvh max-w-2xl flex-col justify-center gap-6 px-6 py-12">
	<div class="flex items-center gap-3">
		<Logo size={32} />
		<h1 class="text-xl font-semibold">Instruksi Penghapusan Data Nacel</h1>
	</div>

	<section class="flex flex-col gap-3 rounded-xl border bg-card p-6 text-sm leading-relaxed">
		<p>
			Untuk menghapus data sambungan media sosial dan token OAuth Anda dari Nacel, masuk ke
			workspace Anda lalu ikuti langkah berikut:
		</p>
		<ol class="list-decimal space-y-1.5 pl-5">
			<li>Buka menu <strong>Koneksi</strong> pada bagian <strong>Media sosial</strong>.</li>
			<li>Nonaktifkan atau putuskan kanal media sosial yang terhubung.</li>
			<li>
				Anda juga dapat mencabut izin aplikasi langsung melalui pengaturan akun Meta/Instagram (<em>
					Apps and websites
				</em>).
			</li>
		</ol>
		<p class="text-muted-foreground">
			Karena setiap instans Nacel dikelola oleh operator workspace masing-masing, hubungi
			administrator workspace jika membutuhkan penghapusan menyeluruh akun workspace atau log audit
			instans.
		</p>
	</section>
</main>
