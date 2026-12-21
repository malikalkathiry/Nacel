<script lang="ts">
	import Logo from '#lib/components/brand/Logo.svelte';
</script>

<svelte:head>
	<title>Kebijakan Privasi · Nacel</title>
</svelte:head>

<main class="mx-auto flex min-h-dvh max-w-2xl flex-col justify-center gap-6 px-6 py-12">
	<div class="flex items-center gap-3">
		<Logo size={32} />
		<h1 class="text-xl font-semibold">Kebijakan Privasi Nacel</h1>
	</div>

	<section class="flex flex-col gap-3 rounded-xl border bg-card p-6 text-sm leading-relaxed">
		<p>
			Nacel adalah aplikasi operasional bisnis UMKM yang di-deploy dan dikelola sendiri oleh
			operator workspace. Data akun media sosial yang disambungkan lewat OAuth resmi hanya digunakan
			di dalam workspace terkait untuk menampilkan profil kanal, memantau izin yang disetujui, dan
			menyiapkan draf/jadwal posting yang disetujui operator.
		</p>
		<p>
			Nacel tidak menyimpan kata sandi akun media sosial pengguna. Token OAuth disimpan terenkripsi
			AES-256-GCM di basis data operator dan tidak dikirim ke pihak ketiga atau log aplikasi.
		</p>
		<p>
			Setiap pengguna atau operator dapat mencabut sambungan kanal media sosial dan menghapus token
			aksesnya kapan saja dari menu <strong>Koneksi</strong> di aplikasi.
		</p>
	</section>
</main>
